import { publishFileOutput as publish } from "safe-bash-contracts/filesystem-output";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { prepareProfiles } from "./profiles.js";
import { monochromePixel } from "./monochrome.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfMemoryBudget, PdfError, PdfFileSource, PdfRetainedDocument, PdfStagedOutputs, PdfStagingStorage, renderRetainedPageToSvg, renderRetainedPagePixels, getDisplayListCropBox,
  encodeRetainedPng, encodeRetainedTiff, encodeJpegChunks, encodePortableBitmapChunks, type PdfOutputEntry } from "@poe-code/pdf-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { isErrnoCode } from "safe-bash-contracts/errors";
import { readBytes, writeBytes, type ByteSink } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { PdftocairoPlan, PdftoppmPlan } from "./parse.js";

export async function executeRetainedRaster(context: CommandContext, plan: PdftoppmPlan, stdout: ByteSink, signal: AbortSignal, maximum: number, publicationError?: (name: string) => { exitCode: number; stderr: string }, cairo: false | PdftocairoPlan["antialias"] = false, grayscaleJpeg = false): Promise<{ exitCode: number }> {
  const encoder = new TextEncoder(), directory = resolvePath(context.cwd, context.env.TMPDIR || "/tmp");
  if (plan.jpegDiagnostics) await writeBytes(context.stderr, encoder.encode(plan.jpegDiagnostics), signal);
  const memoryBudget = context.memoryBudget ? new PdfMemoryBudget(undefined, context.memoryBudget) : undefined;
  const storage = new PdfStagingStorage({ fs: context.fs, directory, memoryBudget });
  const diagnostic = async (message: string, exitCode: number) => { if (!plan.quiet) await writeBytes(context.stderr, encoder.encode(message), signal); return { exitCode }; };
  const warnings = new Set<string>();
  const onWarning = (message: string) => { if (!plan.quiet) warnings.add(message); };
  let source: PdfFileSource | undefined, document: PdfRetainedDocument | undefined, outputs: PdfStagedOutputs | undefined, failed = false;
  try {
    await mkdirFusePath(context.fs, directory, { recursive: true, signal });
    const maxInputBytes = Math.min(maximum, context.inputBudget?.maxBytes ?? Infinity);
    try {
      if (plan.inputPath === "-") {
        async function* input() { let total = 0; for await (const bytes of readBytes(context.stdin, signal)) { total += bytes.length; context.inputBudget?.check(total); yield bytes; } }
        source = await PdfFileSource.fromStream(storage.fs, directory, input(), { maxInputBytes, signal, ...(memoryBudget ? { memoryBudget } : {}) });
      } else {
        const path = resolvePath(context.cwd, plan.inputPath);
        source = await PdfFileSource.open(context.fs, path, { maxInputBytes, signal, ...(memoryBudget ? { memoryBudget } : {}) }); context.inputBudget?.check(source.size);
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return await diagnostic(`I/O Error: Couldn't open file '${plan.inputPath}'\n`, 1);
      throw error;
    }
    const profileFiles = new Map<string, Uint8Array>();
    let totalInputBytes = source.size;
    for (const path of Object.values(plan.profiles)) {
      if (profileFiles.has(path)) continue;
      let profileSource: PdfFileSource | undefined;
      try {
        profileSource = await PdfFileSource.open(context.fs, resolvePath(context.cwd, path), { maxInputBytes: maxInputBytes - totalInputBytes, signal, ...(memoryBudget ? { memoryBudget } : {}) });
        totalInputBytes += profileSource.size; context.inputBudget?.check(totalInputBytes);
        // Admit profile bytes and the tag/curve metadata retained by its transforms.
        memoryBudget?.reserve(profileSource.size * 8 + 4096);
        const bytes = new Uint8Array(profileSource.size);
        let offset = 0;
        for await (const chunk of profileSource.stream(0, profileSource.size, signal)) { bytes.set(chunk, offset); offset += chunk.length; }
        profileFiles.set(path, bytes);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      } finally { await profileSource?.close(); }
    }
    const preparedProfiles = prepareProfiles(plan, profileFiles, !!cairo);
    if (preparedProfiles && "exitCode" in preparedProfiles) return await diagnostic(preparedProfiles.stderr, preparedProfiles.exitCode);
    const profiles = preparedProfiles;
    if (!source.size) return await diagnostic("Syntax Error: Document stream is empty\n", 1);
    let count = 0;
    try {
      document = await PdfRetainedDocument.open(source, storage, { recovery: "repair", signal, ...(plan.password ? { password: plan.password } : {}) });
      for await (const ignored of document.pages()) { void ignored; count++; await yieldTurn(signal); }
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof PdfError) || error.code === "E_LIMIT" || error.code === "E_CANCELLED") throw error;
      return await diagnostic(`PDF Error: ${error.message}\n`, 1);
    }
    // Cairo SVG injects singleFile for output naming, not page-range selection.
    const totalPages = count, endPage = Math.min(totalPages, plan.lastPage > 0 ? plan.lastPage : plan.singleFile && (!cairo || plan.format !== "svg") ? plan.firstPage : totalPages);
    if (plan.firstPage > totalPages || plan.firstPage > endPage) return await diagnostic(`Command Line Error: Wrong page range given: the first page (${plan.firstPage}) can not be after the last page (${endPage}).\n`, 99);
    if (plan.firstPage === endPage && ((plan.evenOnly && plan.firstPage % 2 === 1) || (plan.oddOnly && plan.firstPage % 2 === 0))) {
      await writeBytes(context.stderr, encoder.encode("Invalid even/odd page selection, no pages match criteria.\n"), signal);
      return { exitCode: 99 };
    }
    const prefix = plan.positionals[1], toStdout = !prefix || prefix === "-", retained = document;
    // Splash limits singlefile to the requested first page before parity filtering.
    const lastSelectedPage = plan.singleFile && !cairo ? plan.firstPage : endPage;
    const selected = (number: number) => number >= plan.firstPage && number <= lastSelectedPage && !(plan.oddOnly && number % 2 === 0) && !(plan.evenOnly && number % 2 === 1);
    function name(number: number) {
      if (toStdout) return String(number);
      if (cairo && plan.format === "svg") return prefix!;
      const effective = plan.setPageNo !== undefined ? plan.setPageNo + number - plan.firstPage : number;
      return plan.singleFile && !plan.forceNum ? `${prefix}.${plan.format}` : `${prefix}${plan.sep}${String(effective).padStart(Math.max(String(totalPages).length, String(effective).length), "0")}.${plan.format}`;
    }
    async function* entries(): AsyncGenerator<PdfOutputEntry> {
      for await (const page of retained.pages()) {
        signal.throwIfAborted(); const number = page.index + 1; if (number > lastSelectedPage) break; if (!selected(number)) continue;
        const attributes = await page.attributes(), media = attributes.mediaBox;
        const width = Math.abs(media[2] - media[0]), height = Math.abs(media[3] - media[1]), ox = Math.min(media[0], media[2]), oy = Math.min(media[1], media[3]);
        const box = plan.useCropBox ? getDisplayListCropBox({ width, height, cropBox: [attributes.cropBox[0] - ox, attributes.cropBox[1] - oy, attributes.cropBox[2] - ox, attributes.cropBox[3] - oy] }) : [0, 0, width, height];
        // Pixel targets need physical points; the renderer applies UserUnit to DPI.
        const userUnit = attributes.userUnit ?? 1;
        const ptW = (box[2]! - box[0]!) * userUnit, ptH = (box[3]! - box[1]!) * userUnit;
        const swapTargets = plan.scaleDimensionBeforeRotation && (attributes.rotation === 90 || attributes.rotation === 270);
        const scaleToX = swapTargets ? plan.scaleToY : plan.scaleToX;
        const scaleToY = swapTargets ? plan.scaleToX : plan.scaleToY;
        let { dpiX, dpiY } = plan;
        // Cairo keeps the DPI round-trip rounding; Splash snaps exact pixel targets.
        const rounding = cairo ? 1 : 1 - Number.EPSILON;
        if (plan.scaleTo > 0) dpiX = dpiY = plan.scaleTo * 72 / (Math.max(ptW, ptH) || 1) * rounding;
        else {
          if (scaleToX > 0) { dpiX = (scaleToX * 72) / (ptW || 1) * rounding; if (scaleToY < 0) dpiY = dpiX; }
          if (scaleToY > 0) { dpiY = (scaleToY * 72) / (ptH || 1) * rounding; if (scaleToX < 0) dpiX = dpiY; }
        }
        const pageMemory = memoryBudget ? new PdfMemoryBudget(undefined, memoryBudget) : undefined;
        const onAllocation = (bytes: number) => pageMemory?.reserve(bytes);
        try {
        if(plan.format === "svg") {
          yield {name:name(number),chunks:renderRetainedPageToSvg(page,storage,{...(cairo ? { dimensionUnit: "pt" as const } : {}),dpiX,dpiY,useFreeType:plan.useFreeType,useCropBox:plan.useCropBox,hideAnnotations:plan.hideAnnotations,transparent:plan.transparent,signal,onWarning,onAllocation,
            ...(plan.hasCrop?{cropRect:{x:plan.cropX,y:plan.cropY,width:plan.cropW,height:plan.cropH}}:{})})};
          if(plan.singleFile)break;
          continue;
        }
        const imageStorage = new PagedStorage({ fs: context.fs, cwd: directory, env: {}, signal, ...(memoryBudget ? { memoryBudget } : {}) });
        let pageFailed = false;
        let pixelIterator: AsyncIterator<Uint8Array> | undefined;
        try {
        const swapAxes = (cairo || plan.scaleDimensionBeforeRotation) && !(scaleToX > 0 || scaleToY > 0) && (attributes.rotation === 90 || attributes.rotation === 270);
        const bitmap = await renderRetainedPagePixels(page, storage, { dpiX: swapAxes ? dpiY : dpiX, dpiY: swapAxes ? dpiX : dpiY, useCropBox: plan.useCropBox, hideAnnotations: plan.hideAnnotations, transparent: plan.transparent,
          colorProfiles: profiles, overprint: plan.overprint, cairoSolidColors: !!cairo, cairoAntialias: cairo || undefined, useFreeType: plan.useFreeType, splashImageSampling: !cairo, antialiasText: !cairo && plan.colorMode === "mono" ? false : plan.antialiasText, antialiasVector: plan.antialiasVector, thinLineMode: plan.thinLineMode, tileSize: 1024, signal, imageStorage, onWarning, onAllocation,
          ...(plan.hasCrop ? { cropRect: { x: plan.cropX, y: plan.cropY, width: plan.cropW, height: plan.cropH } } : {}) });
        pixelIterator = bitmap.pixels[Symbol.asyncIterator]();
        const ownedPixels = { [Symbol.asyncIterator]: () => pixelIterator! };
        async function* pixels() {
          let pixel = 0;
          for await (const bytes of ownedPixels) {
            if ((!cairo && plan.colorMode === "gray") || (plan.colorMode !== "rgb" && (plan.format === "png" || (plan.format === "tif" && plan.colorMode === "mono") || plan.format === "jpg" || plan.format === "pbm"))) {
              for (let at = 0; at < bytes.length; at += 4) {
                // Splash grayscale uses different weights from Cairo and monochrome.
                const luminance = Math.round(!cairo && plan.colorMode === "gray"
                  ? 0.30 * bytes[at]! + 0.59 * bytes[at + 1]! + 0.11 * bytes[at + 2]!
                  : 0.299 * bytes[at]! + 0.587 * bytes[at + 1]! + 0.114 * bytes[at + 2]!);
                const value = plan.colorMode === "mono" ? (cairo ? (luminance < 128 ? 0 : 255) : monochromePixel(luminance, pixel % bitmap.width, Math.floor(pixel / bitmap.width))) : luminance;
                pixel++;
                bytes[at] = value; bytes[at + 1] = value; bytes[at + 2] = value;
              }
            }
            yield bytes;
          }
        }
        const chunks = plan.format === "png" ? encodeRetainedPng(bitmap.width, bitmap.height, pixels(), storage, { dpi: dpiX, dpiY, ...(cairo && profiles?.display ? { iccProfile: profiles.display } : {}), alpha: plan.transparent ? "auto" : "opaque", colorMode: cairo ? plan.colorMode : "rgb", signal })
          : plan.format === "tif" ? encodeRetainedTiff(bitmap.width, bitmap.height, pixels(), storage, { dpi: dpiX, dpiY, compression: plan.tiffCompression, alpha: plan.transparent, grayscale: plan.colorMode === "gray" && !plan.transparent, monochrome: plan.colorMode === "mono", signal })
          : plan.format === "jpg" ? encodeJpegChunks(bitmap.width, bitmap.height, pixels(), { quality: plan.jpegQuality, optimize: plan.jpegOptimize, storage, progressive: plan.jpegProgressive, ...(pageMemory ? { memoryBudget: pageMemory } : {}), colorSpace: grayscaleJpeg ? "gray" : plan.jpegColorSpace, dpi: dpiX, dpiY, signal })
          : encodePortableBitmapChunks(plan.format === "pgm" || plan.format === "pbm" ? plan.format : "ppm", bitmap.width, bitmap.height, pixels(), { signal });
        yield { name: name(number), chunks }; if (plan.singleFile) break;
        } catch (error) { pageFailed = true; throw error; }
        finally {
          const results = await Promise.allSettled([pixelIterator?.return?.()]);
          await imageStorage.close().catch(error => { if (!pageFailed) throw error; });
          if (!pageFailed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
        }
        } finally { pageMemory?.close(); }
      }
    }
    const producer = entries();
    let producerFailed = false;
    async function report() {
      for (const message of warnings) await writeBytes(context.stderr, encoder.encode(`Syntax Error: ${message}\n`), signal);
      if (plan.progress && !plan.quiet) for (let number = plan.firstPage; number <= lastSelectedPage; number++) {
        if (!selected(number)) continue;
        await writeBytes(context.stderr, encoder.encode(`${number} ${endPage} ${toStdout ? "-" : name(number)}\n`), signal); if (plan.singleFile) break;
      }
    }
    async function* prepared() {
      if (plan.singleFile && !toStdout) {
        // The filesystem publication stage already owns the only output. Finish
        // page cleanup before it commits, rather than spooling that output twice.
        for await (const entry of producer) yield {
          name: entry.name,
          async *contents() {
            const release = memoryBudget?.reserve(65536);
            try {
              // Copy borrowed encoder fragments before advancing the encoder.
              // One fixed window also bounds read-ahead while publication waits.
              const buffer = new Uint8Array(65536);
              let used = 0;
              for await (const bytes of entry.chunks) {
                signal.throwIfAborted();
                for (let offset = 0; offset < bytes.length;) {
                  const count = Math.min(buffer.length - used, bytes.length - offset);
                  buffer.set(bytes.subarray(offset, offset + count), used);
                  used += count; offset += count;
                  if (used === buffer.length) {
                    yield buffer;
                    signal.throwIfAborted();
                    used = 0;
                  }
                }
              }
              if (used) yield buffer.subarray(0, used);
              await producer.return(undefined);
              await report();
            } catch (error) { producerFailed = true; throw error; }
            finally { release?.(); }
          }
        };
      } else {
        outputs = await PdfStagedOutputs.create(storage, producer, { signal });
        await report();
        yield* outputs.entries();
      }
    }
    try {
      for await (const entry of prepared()) {
        if (toStdout) for await (const bytes of entry.contents()) await writeBytes(stdout, bytes, signal);
        else try { await publish(context, resolvePath(context.cwd, entry.name), entry.contents(), signal); }
        catch (error) {
          signal.throwIfAborted();
          if (producerFailed || !(error instanceof Error) || !("code" in error) || !isErrnoCode(error.code)
            || error.code === "ENOSPC" || error.code === "ECANCELED" || error.code === "EINTR") throw error;
          const failure = publicationError?.(entry.name) ?? { exitCode: 1, stderr: `Could not write image to ${entry.name}; exiting\n` };
          await writeBytes(context.stderr, encoder.encode(failure.stderr), signal);
          return { exitCode: failure.exitCode };
        }
      }
    } catch (error) { producerFailed = true; throw error; }
    finally { await producer.return(undefined).catch(error => { if (!producerFailed) throw error; }); }
    return { exitCode: 0 };
  } catch (error) {
    failed = true;
    signal.throwIfAborted();
    if (!(error instanceof Error) || !("code" in error) || !isErrnoCode(error.code)
      || error.code === "ECANCELED" || error.code === "EINTR") throw error;
    return await diagnostic(`I/O Error: ${error.code}: ${error.message}\n`, 1);
  }
  finally { const results = await Promise.allSettled([outputs?.close(), document?.close(), source?.close()]); memoryBudget?.close(); if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
}


export { publish };
