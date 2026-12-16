import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { ordinaryTextBounds, textPageGeometry } from "./text-geometry.js";
import { publishPdfOutput } from "./retained-output.js";
import { streamTextGeometryPage, type RawTextGeometry } from "./retained-bbox.js";
import { streamTextHtml, streamTextHtmlStart } from "./text-markup.js";
import { getPdfEncryptionInfo, PdfPasswordError, PdfMemoryBudget, PdfError, PdfNameIndex, PdfFileSource, PdfRetainedDocument, PdfStagingStorage, type PdfRetainedPage } from "@poe-code/pdf-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { readBytes, writeBytes, type ByteSink } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import { yieldTurn } from "safe-bash-contracts/yield";
import { encodePopplerChunks } from "./output-encoding.js";

interface RawTextPlan {
  readonly raw: boolean;
  readonly removeHyphens: boolean | "soft";
  readonly layout: boolean;
  readonly colspacing?: number;
  readonly fixed?:number;
  readonly linespacing?:number;
  readonly inputFile?: string;
  readonly outputFile?: string;
  readonly opw?: string;
  readonly upw?: string;
  readonly firstPage: number;
  readonly lastPage: number;
  readonly lastPageExplicit: boolean;
  readonly quiet: boolean;
  readonly htmlmeta: boolean;
  readonly tsv: boolean;
  readonly bbox: boolean;
  readonly bboxLayout: boolean;
  readonly urls: boolean;
  readonly invalidEolWarning: boolean;
  readonly nopgbrk: boolean;
  readonly nodiag: boolean;
  readonly clip: boolean;
  readonly cropbox: boolean;
  readonly cropX?: number;
  readonly cropY?: number;
  readonly cropW?: number;
  readonly cropH?: number;
  readonly resolution: number;
  readonly encoding: string;
  readonly eol: "unix" | "dos" | "mac";
}


/** Keep command inputs, extraction state and atomic output on caller-authorized
 * retained storage for every text, layout, bbox and TSV mode. */
export async function executeRetainedText(context: CommandContext, plan: RawTextPlan, stdout: ByteSink, signal: AbortSignal, maxInputBytes = Infinity): Promise<{ exitCode: number }> {
  const encoder = new TextEncoder(), inputPath = plan.inputFile ?? "-", outputPath = plan.outputFile ?? "-";
  const warning = plan.invalidEolWarning ? "Bad '-eol' value on command line\n" : "";
  async function error(message: string, exitCode: number, includeWarning = true) {
    if (!plan.quiet) await writeBytes(context.stderr, encoder.encode((includeWarning ? warning : "") + message), signal);
    return { exitCode };
  }
  const directory = resolvePath(context.cwd, context.env.TMPDIR || "/tmp");
  const memoryBudget = context.memoryBudget ? new PdfMemoryBudget(undefined, context.memoryBudget) : undefined;
  const storage = new PdfStagingStorage({ fs: context.fs, directory, ...(memoryBudget ? { memoryBudget } : {}) });
  let source: PdfFileSource | undefined, document: PdfRetainedDocument | undefined, result: PdfFileSource | undefined, failed = false;
  try {
    await mkdirFusePath(context.fs, directory, { recursive: true, signal });
    const maximum = Math.min(maxInputBytes, context.inputBudget?.maxBytes ?? Infinity);
    try {
      if (inputPath === "-") {
        async function* input() {
          let total = 0, turns = 0;
          for await (const bytes of readBytes(context.stdin, signal)) {
            if (++turns % 64 === 0) await yieldTurn(signal);
            total += bytes.length; context.inputBudget?.check(total); yield bytes;
          }
        }
        source = await PdfFileSource.fromStream(storage.fs, directory, input(), { maxInputBytes: maximum, signal, ...(memoryBudget ? { memoryBudget } : {}) });
      } else {
        const path = resolvePath(context.cwd, inputPath);

        source = await PdfFileSource.open(context.fs, path, { maxInputBytes: maximum, signal, ...(memoryBudget ? { memoryBudget } : {}) });
        context.inputBudget?.check(source.size);
      }
    } catch (failure) {
      signal.throwIfAborted();
      if (failure instanceof Error && "code" in failure && failure.code === "ENOENT") {
        return await error(`I/O Error: Couldn't open file '${inputPath}': No such file or directory.\n`, 1, false);
      }
      throw failure;
    }
    if (!source.size) return await error("Syntax Error: Document stream is empty\n", 1);
    let pageCount = 0;
    try {
      for (const [owner, password] of [[true, plan.opw], [false, plan.upw ?? ""]] as const) {
        if (password === undefined) continue;
        try { document = await PdfRetainedDocument.open(source, storage, { recovery: "repair", signal, password }); }
        catch (error) { signal.throwIfAborted(); if (error instanceof PdfPasswordError) continue; throw error; }
        const info = document.encryption ? getPdfEncryptionInfo(document.encryption) : undefined;
        if (!info || (owner ? info.ownerPasswordMatched : info.userPasswordMatched)) break;
        await document.close(); document = undefined;
      }
      if (!document) return await error("Command Line Error: Incorrect password\n", 1);
      for await (const ignored of document.pages()) { void ignored; pageCount++; await yieldTurn(signal); }
    } catch (failure) {
      signal.throwIfAborted();
      if (!(failure instanceof PdfError)) throw failure;
      if (failure.code === "E_PASSWORD" || (failure.code === "E_CAPABILITY" && failure.message === "Invalid PDF password")) return await error("Command Line Error: Incorrect password\n", 1);
      if (failure.code !== "E_PARSE") throw failure;
      return await error(`Syntax Error: ${failure.message}\n`, 1);
    }
    const first = Math.max(1, plan.firstPage);
    const last = !plan.lastPageExplicit || plan.lastPage === 0 || plan.lastPage > pageCount ? pageCount : plan.lastPage;
    if (first > pageCount || first > last) return await error(`Command Line Error: Wrong page range given: the first page (${first}) can not be after the last page (${last}).\n`, 99);
    const retained = document; let emptyPageWarning = false;
    async function* text() {
      if (plan.bbox) yield* streamTextHtmlStart(key => retained.streamInfoValue(key), "doc");
      else if (plan.tsv) yield encoder.encode("level\tpage_num\tpar_num\tblock_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n");
      for await (const page of retained.pages()) {
        await yieldTurn(signal);
        if (page.index + 1 < first) continue;
        if (page.index + 1 > last) break;
        const pageMemory = memoryBudget ? new PdfMemoryBudget(undefined, memoryBudget) : undefined;
        const allocation = pageMemory ? { onAllocation: (bytes: number) => { pageMemory.reserve(bytes); } } : {};
        try {
          const geometry = await rawGeometry(page, plan);
          if (plan.bbox || (plan.tsv&&!plan.raw)) {
            const hasWords = yield* streamTextGeometryPage(page, storage, geometry!, { ...plan, ...allocation, tsv:plan.tsv&&!plan.bbox, signal });
            if (plan.bbox&&!hasWords && !plan.bboxLayout && !plan.quiet) emptyPageWarning = true;
            continue;
          }
          if (plan.tsv) {
            // Raw TSV has page rows only, but still evaluate content so retained
            // reads, decoding, validation and cancellation follow extraction.
            for await (const ignored of page.evaluateSteps(storage, { signal, skipImages: true, ...allocation })) { void ignored; }
            yield encoder.encode(`1\t${page.index + 1}\t0\t0\t0\t0\t0.000000\t0.000000\t${geometry.reportedWidth.toFixed(6)}\t${geometry.reportedHeight.toFixed(6)}\t-1\t###PAGE###\n`);
            continue;
          }
          const textOptions={...allocation,pageBounds:ordinaryTextBounds(geometry, plan),textTransform:geometry.textTransform,rejoinHyphens:!plan.raw&&plan.removeHyphens,discardDiagonal:plan.nodiag,clipText:plan.clip,colSpacing:plan.colspacing,fixedPitch:plan.fixed,lineSpacing:plan.linespacing,signal};
          const raw = plan.raw?page.streamRawText(storage,textOptions):plan.layout?page.streamLayoutText(storage,textOptions):page.streamLogicalText(storage,textOptions);
          let lastByte: number | undefined;
          if (!plan.urls) { for await(const bytes of raw){lastByte=bytes.at(-1)??lastByte;yield bytes;} }
          else {
            const names = new PdfNameIndex(storage, Infinity, signal);
            let body: PdfFileSource | undefined, pageFailed = false;
            try {
              body = await PdfFileSource.fromStream(storage.fs, directory, raw, { signal, ...(memoryBudget ? { memoryBudget } : {}) });
              for await (const bytes of body.stream(0, body.size, signal)) { lastByte = bytes.at(-1) ?? lastByte; yield bytes; }
              for await (const annotation of page.annotations()) {
                const uri = annotation.uri;
                if (!uri || !(await names.intern(uri)).added || await containsText(body, uri, signal)) continue;
                if (lastByte !== undefined && lastByte !== 10) yield new Uint8Array([10]);
                yield encoder.encode(uri); yield new Uint8Array([10]); lastByte = 10;
              }
            } catch (failure) { pageFailed = true; throw failure; }
            finally {
              const results = await Promise.allSettled([raw.return(), body?.close(), names.close()]);
              if (!pageFailed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
            }
          }
          if(!plan.raw&&lastByte!==undefined){if(lastByte!==10)yield new Uint8Array([10]);if(!plan.layout)yield new Uint8Array([10]);}
          if (!plan.nopgbrk) yield new Uint8Array([12]);
        } finally { pageMemory?.close(); }
      }
      if (plan.bbox) yield encoder.encode("</doc>\n</body>\n</html>\n");
    }
    const formatted = plan.htmlmeta && !plan.bbox
      ? streamTextHtml(encodePopplerChunks(text(), "UTF-8", plan.tsv ? "unix" : plan.eol), key => retained.streamInfoValue(key)) : text();
    const producer = encodePopplerChunks(formatted, plan.encoding, plan.htmlmeta || plan.tsv || plan.bbox ? "unix" : plan.eol);
    let producerFailed = false;
    try {
      if (outputPath === "-") {
        const capacity = 16 * 1024;
        const release = context.memoryBudget?.reserve(capacity);
        try {
          const buffer = new Uint8Array(capacity);
          const width = plan.encoding === "UTF-16" ? 2 : 1;
          const newline = !plan.htmlmeta && !plan.tsv && !plan.bbox && plan.eol === "mac" ? 13 : 10;
          let used = 0;
          for (;;) {
            signal.throwIfAborted();
            let next: IteratorResult<Uint8Array, void>;
            try { next = await producer.next(); }
            catch (failure) {
              // Extraction may fail mid-line. Preserve the already produced prefix,
              // but never retry a failed sink write or flush after cancellation.
              if (used) await writeBytes(stdout, buffer.subarray(0, used), signal);
              throw failure;
            }
            if (next.done) break;
            const bytes = next.value;
            for (let start = 0; start < bytes.length;) {
              const limit = Math.min(bytes.length, start + capacity - used);
              let end = start, boundary = false;
              while (end < limit) {
                // UTF-16 output is big-endian and each encoded fragment contains
                // complete code units; a lone 0A/0C byte is not a separator.
                const code = width === 2 ? bytes[end]! * 256 + bytes[end + 1]! : bytes[end]!;
                end += width;
                if (code === newline || code === 12) { boundary = true; break; }
              }
              buffer.set(bytes.subarray(start, end), used);
              used += end - start; start = end;
              if (boundary || used === capacity) {
                await writeBytes(stdout, buffer.subarray(0, used), signal);
                used = 0;
              }
            }
          }
          if (used) await writeBytes(stdout, buffer.subarray(0, used), signal);
        } finally { release?.(); }
      } else {
        result = await PdfFileSource.fromStream(storage.fs, directory, producer, { signal, ...(memoryBudget ? { memoryBudget } : {}) });
      }
    }
    catch (failure) { producerFailed = true; throw failure; }
    finally {
      // The cancellable spool can reject before its producer settles. Retire
      // evaluation and its decoded sources before closing the document.
      await producer.return().catch(error => { if (!producerFailed) throw error; });
    }
    if (warning || emptyPageWarning) await writeBytes(context.stderr, encoder.encode(warning + (emptyPageWarning ? "no word list\n" : "")), signal);
    if (result) {
      try { await publishPdfOutput(context, resolvePath(context.cwd, outputPath), result.stream(0, result.size, signal), signal); }
      catch (failure) {
        signal.throwIfAborted();
        if (failure instanceof PdfError && failure.code === "E_LIMIT") throw failure;
        if (!(failure instanceof Error) || !("code" in failure)) throw failure;
        return await error(`I/O Error: Couldn't open text file '${outputPath}'\n`, 2, false);
      }
    }
    return { exitCode: 0 };
  } catch (failure) {
    failed = true;
    signal.throwIfAborted();
    if (failure instanceof PdfError && (failure.code === "E_PARSE" || failure.code === "E_CAPABILITY")) {
      return await error(`pdftotext: '${inputPath}': PDF Error: ${failure.message}\n`, 1);
    }
    throw failure;
  }
  finally {
    try {
      const closed = await Promise.allSettled([document?.close(), source?.close(), result?.close()]);
      if (!failed) for (const entry of closed) if (entry.status === "rejected") await Promise.reject(entry.reason);
    } finally { memoryBudget?.close(); }
  }
}

/** Search staged UTF-8 text without retaining the page. Only one annotation's
 * overlap is live; individual COS string admission remains the parser's job. */
async function containsText(source: PdfFileSource, needle: string, signal: AbortSignal): Promise<boolean> {
  const decoder = new TextDecoder(); let overlap = "";
  for await (const bytes of source.stream(0, source.size, signal)) {
    await yieldTurn(signal);
    const text = overlap + decoder.decode(bytes, { stream: true });
    if (text.includes(needle)) return true;
    overlap = needle.length > 1 ? text.slice(-(needle.length - 1)) : "";
  }
  return (overlap + decoder.decode()).includes(needle);
}

async function rawGeometry(page: PdfRetainedPage, plan: RawTextPlan): Promise<RawTextGeometry> {
  const { mediaBox, cropBox, rotation } = await page.attributes();
  const cropbox = plan.cropbox && (plan.bbox || plan.tsv);
  const geometry = textPageGeometry(mediaBox, rotation, cropbox ? cropBox : undefined);
  const cropping = cropbox || plan.cropX !== undefined || plan.cropY !== undefined || plan.cropW !== undefined || plan.cropH !== undefined;
  const scale = plan.resolution / 72, minX = (plan.cropX ?? 0) / scale, minTop = (plan.cropY ?? 0) / scale;
  const maxX = plan.cropW !== undefined && plan.cropW > 0 ? minX + plan.cropW / scale : geometry.width;
  const maxTop = plan.cropH !== undefined && plan.cropH > 0 ? minTop + plan.cropH / scale : geometry.height;
  return { ...geometry, ...(cropping ? { crop: [minX, geometry.height - maxTop, maxX, geometry.height - minTop] as const } : {}) };
}
