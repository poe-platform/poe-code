import { monochromePixel } from "./monochrome.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfError, PdfFileSource, PdfRetainedDocument, PdfStagedOutputs, PdfStagingStorage, renderRetainedPageToSvg, renderRetainedPagePixels, getDisplayListCropBox,
  encodeRetainedPng, encodeRetainedTiff, encodeJpegChunks, encodePortableBitmapChunks, type PdfOutputEntry } from "@poe-code/pdf-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { FsError, isFsError } from "safe-bash-contracts/errors";
import { readBytes, writeBytes, type ByteSink } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { PdftoppmPlan } from "./parse.js";

export async function executeRetainedRaster(context: CommandContext, plan: PdftoppmPlan, stdout: ByteSink, signal: AbortSignal, maximum: number, publicationError?: (name: string) => { exitCode: number; stderr: string }, cairo = false, grayscaleJpeg = false): Promise<{ exitCode: number }> {
  const encoder = new TextEncoder(), directory = resolvePath(context.cwd, context.env.TMPDIR || "/tmp");
  const storage = new PdfStagingStorage({ fs: context.fs, directory });
  const diagnostic = async (message: string, exitCode: number) => { if (!plan.quiet) await writeBytes(context.stderr, encoder.encode(message), signal); return { exitCode }; };
  const warnings = new Set<string>();
  const onWarning = (message: string) => { if (!plan.quiet) warnings.add(message); };
  let source: PdfFileSource | undefined, document: PdfRetainedDocument | undefined, outputs: PdfStagedOutputs | undefined, failed = false;
  try {
    await context.fs.mkdir(directory, { recursive: true, signal });
    const maxInputBytes = Math.min(maximum, context.inputBudget?.maxBytes ?? Infinity);
    try {
      if (plan.inputPath === "-") {
        async function* input() { let total = 0; for await (const bytes of readBytes(context.stdin, signal)) { total += bytes.length; context.inputBudget?.check(total); yield bytes; } }
        source = await PdfFileSource.fromStream(storage.fs, directory, input(), { maxInputBytes, signal });
      } else {
        const path = resolvePath(context.cwd, plan.inputPath); context.inputBudget?.check((await context.fs.stat(path, { signal })).size);
        source = await PdfFileSource.open(context.fs, path, { maxInputBytes, signal }); context.inputBudget?.check(source.size);
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return await diagnostic(`I/O Error: Couldn't open file '${plan.inputPath}'\n`, 1);
      throw error;
    }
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
    const totalPages = count, endPage = plan.lastPage > 0 ? Math.min(totalPages, plan.lastPage) : totalPages;
    if (plan.firstPage > totalPages || plan.firstPage > endPage) return await diagnostic(`Command Line Error: Wrong page range given: the first page (${plan.firstPage}) can not be after the last page (${endPage}).\n`, 99);
    const prefix = plan.positionals[1], toStdout = !prefix || prefix === "-", retained = document;
    const selected = (number: number) => number >= plan.firstPage && number <= endPage && !(plan.oddOnly && number % 2 === 0) && !(plan.evenOnly && number % 2 === 1);
    function name(number: number) {
      if (toStdout) return String(number);
      const effective = plan.setPageNo !== undefined ? plan.setPageNo + number - plan.firstPage : number;
      return plan.singleFile && !plan.forceNum ? `${prefix}.${plan.format}` : `${prefix}${plan.sep}${String(effective).padStart(Math.max(String(totalPages).length, String(effective).length), "0")}.${plan.format}`;
    }
    async function* entries(): AsyncGenerator<PdfOutputEntry> {
      for await (const page of retained.pages()) {
        signal.throwIfAborted(); const number = page.index + 1; if (number > endPage) break; if (!selected(number)) continue;
        const attributes = await page.attributes(), media = attributes.mediaBox;
        const width = Math.abs(media[2] - media[0]), height = Math.abs(media[3] - media[1]), ox = Math.min(media[0], media[2]), oy = Math.min(media[1], media[3]);
        const box = plan.useCropBox ? getDisplayListCropBox({ width, height, cropBox: [attributes.cropBox[0] - ox, attributes.cropBox[1] - oy, attributes.cropBox[2] - ox, attributes.cropBox[3] - oy] }) : [0, 0, width, height];
        const ptW = box[2]! - box[0]!, ptH = box[3]! - box[1]!;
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
        if(plan.format === "svg") {
          yield {name:name(number),chunks:renderRetainedPageToSvg(page,storage,{...(cairo ? { dimensionUnit: "pt" as const } : {}),dpiX,dpiY,useCropBox:plan.useCropBox,hideAnnotations:plan.hideAnnotations,transparent:plan.transparent,signal,onWarning,
            ...(plan.hasCrop?{cropRect:{x:plan.cropX,y:plan.cropY,width:plan.cropW,height:plan.cropH}}:{})})};
          if(plan.singleFile)break;
          continue;
        }
        const imageStorage = new PagedStorage({ fs: context.fs, cwd: directory, env: {}, signal }, 4);
        let pageFailed = false;
        let pixelIterator: AsyncIterator<Uint8Array> | undefined;
        try {
        const swapAxes = cairo && !(scaleToX > 0 || scaleToY > 0) && (attributes.rotation === 90 || attributes.rotation === 270);
        const bitmap = await renderRetainedPagePixels(page, storage, { dpiX: swapAxes ? dpiY : dpiX, dpiY: swapAxes ? dpiX : dpiY, useCropBox: plan.useCropBox, hideAnnotations: plan.hideAnnotations, transparent: plan.transparent,
          cairoSolidColors: cairo, splashImageSampling: !cairo, antialiasText: !cairo && plan.colorMode === "mono" ? false : plan.antialiasText, antialiasVector: plan.antialiasVector, thinLineMode: plan.thinLineMode, tileSize: 256, signal, imageStorage, onWarning,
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
        const chunks = plan.format === "png" ? encodeRetainedPng(bitmap.width, bitmap.height, pixels(), storage, { dpi: dpiX, dpiY, colorMode: cairo ? plan.colorMode : "rgb", signal })
          : plan.format === "tif" ? encodeRetainedTiff(bitmap.width, bitmap.height, pixels(), storage, { dpi: dpiX, dpiY, compression: plan.tiffCompression, grayscale: plan.colorMode === "gray" && !plan.transparent, monochrome: plan.colorMode === "mono", signal })
          : plan.format === "jpg" ? encodeJpegChunks(bitmap.width, bitmap.height, pixels(), { quality: plan.jpegQuality, colorSpace: grayscaleJpeg ? "gray" : plan.jpegColorSpace, dpi: dpiX, dpiY, signal })
          : encodePortableBitmapChunks(plan.format === "pgm" || plan.format === "pbm" ? plan.format : "ppm", bitmap.width, bitmap.height, pixels(), { signal });
        yield { name: name(number), chunks }; if (plan.singleFile) break;
        } catch (error) { pageFailed = true; throw error; }
        finally {
          const results = await Promise.allSettled([pixelIterator?.return?.()]);
          await imageStorage.close().catch(error => { if (!pageFailed) throw error; });
          if (!pageFailed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
        }
      }
    }
    const producer = entries();
    let producerFailed = false;
    try { outputs = await PdfStagedOutputs.create(storage, producer, { signal }); }
    catch (error) { producerFailed = true; throw error; }
    finally { await producer.return(undefined).catch(error => { if (!producerFailed) throw error; }); }
    for (const message of warnings) await writeBytes(context.stderr, encoder.encode(`Syntax Error: ${message}\n`), signal);
    if (plan.progress && !plan.quiet) for (let number = plan.firstPage; number <= endPage; number++) {
      if (!selected(number)) continue;
      await writeBytes(context.stderr, encoder.encode(`${number} ${endPage} ${toStdout ? "-" : name(number)}\n`), signal); if (plan.singleFile) break;
    }
    for await (const entry of outputs.entries()) {
      if (toStdout) for await (const bytes of entry.contents()) await writeBytes(stdout, bytes, signal);
      else try { await publish(context, resolvePath(context.cwd, entry.name), entry.contents(), signal); }
      catch (error) { signal.throwIfAborted(); if (!(error instanceof Error) || !("code" in error)) throw error; const failure = publicationError?.(entry.name) ?? { exitCode: 1, stderr: `Could not write image to ${entry.name}; exiting\n` }; await writeBytes(context.stderr, encoder.encode(failure.stderr), signal); return { exitCode: failure.exitCode }; }
    }
    return { exitCode: 0 };
  } catch (error) { failed = true; throw error; }
  finally { const results = await Promise.allSettled([outputs?.close(), document?.close(), source?.close()]); if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
}

export async function publish(context: CommandContext, path: string, chunks: AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<void> {
  const fs = context.fs;
  const capabilities = await fs.capabilitiesFor?.(path, { signal, create: true, stagingAncestry: true }) ?? fs.capabilities;
  if (!capabilities.atomicFileStaging || !capabilities.retainedStagingWrite || !capabilities.retainedStagingCleanup ||
      !fs.createStagedFile || !fs.publishStagedFile) {
    throw new FsError("ENOTSUP", { path, message: "PDF output requires retained atomic staging" });
  }
  // Remote providers can atomically compare parent and destination receipts,
  // even though they cannot execute a synchronous JavaScript commit callback.
  const resolution = capabilities.atomicStagingAncestry && capabilities.synchronousStagingResolution && capabilities.guardedStagingPublication && fs.prepareStagingResolution
    ? await fs.prepareStagingResolution(path, { signal })
    : await (async () => {
      if (!fs.realpath) throw new FsError("ENOTSUP", { path });
      const parentPath = await fs.realpath(resolvePath(path, ".."), { signal });
      const target = resolvePath(parentPath, path.slice(path.lastIndexOf("/") + 1));
      const parent = await fs.stat(parentPath, { signal });
      let destination = null;
      try { destination = await fs.lstat(target, { signal }); }
      catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
      if (destination && destination.type !== "file") throw new FsError("EINVAL", { path });
      return { path: target, parent, destination, ancestors: undefined, validate: undefined };
    })();
  const directory = resolvePath(resolution.path, "..");
  const staging = await fs.createStagedFile(`${directory}/.pdf-${crypto.randomUUID()}`, "output", { type: "file", data: new Uint8Array() },
    { parent: resolution.parent, retainCleanup: true, signal });
  let failed = false;
  try {
    if (!staging.writer || !staging.cleanup) throw new FsError("ENOTSUP", { path, message: "PDF backend omitted retained staging handles" });
    for await (const bytes of chunks) await writeFileOutput({ ...context, signal }, bytes, data => staging.writer!.write(data, { signal }));
    const stat = await staging.writer.finish({ signal });
    await fs.publishStagedFile({ ...staging, file: { ...staging.file, stat } }, resolution.path,
      { parent: resolution.parent, destination: resolution.destination, ...(resolution.ancestors && resolution.validate ? { ancestors: resolution.ancestors, commitGuard: resolution.validate } : {}), signal });
  } catch (failure) { failed = true; throw failure; } finally {
    const cleanup = async () => { try { await staging.cleanup?.remove(); } finally { await staging.cleanup?.close(); } };
    await cleanup().catch(failure => { if (!failed) throw failure; });
  }
}

