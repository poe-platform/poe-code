import {editableFontFamily} from "./html-editable.js";
import { singlePageSheets } from "./pdf-single-page-sheets.js";
import { docxMetadata, isWordPackage } from "./docx-parts.js";
import { isBinaryWordInput } from "./binary-word.js";
import {scopeFuseFileSystem,resolveFusePublicationTarget,resolveFusePath,mkdirFusePath} from "@poe-code/safe-fs/runtime-core";
import { RetainedPlainText, plainTextStories } from "./retained-plain.js";
import { resolvePath } from "@poe-code/safe-fs/core";
import { FsError } from "@poe-code/safe-fs/contracts";
import { writeBytes, type ByteSink } from "safe-bash-contracts/io";
import { yieldTurn } from "safe-bash-contracts/yield";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { escapeHtmlText } from "./html-escape.js";
import {htmlNoteAnchor} from "./html-note.js";
import type { RetainedRtfText } from "./retained-rtf.js";
import type { RetainedTextSnapshot } from "./retained-blocks.js";
import { withSofficeInputs, type RetainedSofficeContext, type SofficeSnapshot } from "./retained-input.js";
import type { SofficeLimits } from "./index.js";

type Context = RetainedSofficeContext & { readonly stdout: ByteSink; readonly stderr: ByteSink; readonly registerCleanup?: NonNullable<CommandContext["registerCleanup"]> };

/** Keep the legacy conversion order, including reads of earlier generated outputs. */
export async function tryRetainedTextConversion(args: { readonly inputs: readonly string[]; readonly outdir: string; readonly convertSpec: string | undefined },
  context: Context, limits: SofficeLimits, chargeOutput: (bytes: number) => void): Promise<{ exitCode: number } | undefined> {
  const { fs, cwd, signal } = context, { inputs, convertSpec, outdir } = args;
  if (!convertSpec || !inputs.length) return undefined;
  const colon = convertSpec.indexOf(":"), nextColon = colon < 0 ? -1 : convertSpec.indexOf(":", colon + 1);
  const format = (colon < 0 ? convertSpec : convertSpec.slice(0, colon)).toLowerCase();
  const explicitFilter = colon < 0 ? "" : convertSpec.slice(colon + 1, nextColon < 0 ? undefined : nextColon);
  if (["xls", "fods", "pptx", "odp", "doc"].includes(format) || explicitFilter === "Text (encoded)" && !(format === "txt" && inputs.every(isWordPackage)) ||
      inputs.some(input => input.toLowerCase().endsWith(".fods") ||
        format === "odt" && !isWordPackage(input) && !input.toLowerCase().endsWith(".doc") || format === "ods" && !input.toLowerCase().endsWith(".xlsx"))) return undefined;
  const structured = [".xls", ".pdf", ".docx", ".dotx", ".docm", ".odt", ".ods", ".odp", ".xlsx", ".pptx", ".html", ".htm", ".csv"];
  const pptxConversion = (input: string) => input.toLowerCase().endsWith(".pptx");
  const plainTableConversion = (input: string) => ![...structured, ".rtf"].some(extension => input.toLowerCase().endsWith(extension)) && ["csv", "xlsx"].includes(format);
  const openDocumentConversion = (input: string) => [".odt", ".ods", ".odp"].some(extension => input.toLowerCase().endsWith(extension)) &&
    !(input.toLowerCase().endsWith(".ods") && ["csv", "xlsx", "pdf", "html"].includes(format));
  const spreadsheetTextConversion = (input: string) => input.toLowerCase().endsWith(".xlsx") && !["pdf", "html", "docx", "xlsx", "csv", "ods"].includes(format);
  if (!inputs.every(input => pptxConversion(input) || isWordPackage(input) || plainTableConversion(input) || openDocumentConversion(input) || [".xlsx", ".csv"].some(extension => input.toLowerCase().endsWith(extension)) ? true : input.toLowerCase().endsWith(".ods") && (format === "csv" || format === "xlsx" || format === "pdf" || format === "html") ? true :
    input.toLowerCase().endsWith(".rtf") ? true :
    !structured.some(extension => input.toLowerCase().endsWith(extension)) && !["xlsx", "csv"].includes(format))) return undefined;
  return withSofficeInputs(inputs, context, limits, async (storage, sources) => {
    const original = new Map(sources), pending = new Map<string, SofficeSnapshot>(), messages: string[] = [];
    let richText: RetainedRtfText | undefined;
    const plain = new RetainedPlainText(storage, signal);
    const txt = new RetainedPlainText(storage, signal, plainTextStories);
    const parsedRtf = new WeakMap<SofficeSnapshot, RetainedTextSnapshot>(), parsedPlain = new WeakMap<SofficeSnapshot, RetainedTextSnapshot>();
    const encoder = new TextEncoder();
    let stderr = "";
    for (const input of inputs) {
      signal.throwIfAborted();
      const inputSource = sources.get(resolvePath(cwd, input));
      if (!inputSource) { stderr = `Error: source file could not be loaded: ${input}\n`; break; }
      let source = inputSource;
      const binaryWord = isBinaryWordInput(await storage.read(source.position, Math.min(8, source.size)));
      if (binaryWord && !["txt", "pdf", "docx", "html", "rtf", "odt"].includes(format)) {
        stderr = "Error: Unsupported binary Word input; save as DOCX or RTF before converting\n";
        break;
      }
      const basename = input.split("/").at(-1) ?? "document", dot = basename.lastIndexOf(".");
      const stem = dot >= 0 && dot < basename.length - 1 ? basename.slice(0, dot) : basename;
      const path = resolvePath(cwd, outdir, `${stem}.${format}`);
      let output = source;
      const filterOptions = nextColon < 0 ? undefined : convertSpec.slice(nextColon + 1);
      if (format === "csv" && (await import("./starcalc-csv.js")).starCalcCsvOptions(filterOptions).sheet !== 0 && [".xlsx", ".ods"].some(extension => input.toLowerCase().endsWith(extension))) {
        const outputs: { name: string; snapshot: SofficeSnapshot }[] = [];
        try {
          await (await import("./csv-sheets.js")).convertCsvSheets({ kind: "range", filename: input, source: { size: source.size,
            async read(offset, maximum) {
              signal.throwIfAborted();
              return new Uint8Array(await storage.read(source.position + offset, Math.min(16384, maximum, source.size - offset)));
            }
          } }, filterOptions, signal, name => {
            const snapshot = { position: storage.allocate(0), size: 0 };
            outputs.push({ name, snapshot });
            return { async write(bytes) {
              for (let offset = 0; offset < bytes.length; offset += 16384) {
                signal.throwIfAborted();
                const part = bytes.subarray(offset, offset + 16384);
                await storage.append(part); snapshot.size += part.length;
              }
            } };
          }, { fs, directory: cwd });
        } catch (error) {
          signal.throwIfAborted(); stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
          messages.length = 0; break;
        }
        messages.push(`convert ${input} -> ${path} using filter : ${explicitFilter || "Text - txt - csv (StarCalc)"}\n`);
        for (const { name, snapshot } of outputs) {
          const sheetPath = resolvePath(cwd, outdir, `${stem}-${name}.csv`);
          sources.set(sheetPath, snapshot); pending.set(sheetPath, snapshot);
          messages.push(`Writing sheet ${name} -> ${sheetPath}\n`);
        }
        continue;
      }
      const wordPackage = isWordPackage(input) || binaryWord && format !== "txt";
      if (binaryWord) {
        try { source = await (await import("./retained-word97.js")).retainWord97Text(storage, source, context, format !== "txt"); output = source; }
        catch (error) {
          signal.throwIfAborted(); stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
          messages.length = 0; break;
        }
      }
      if (binaryWord && (format === "txt" || format === "docx")) {
        output = source;
      } else if (plainTableConversion(input) || (input.toLowerCase().endsWith(".csv") && !(format === "pdf" && singlePageSheets(filterOptions))) || (input.toLowerCase().endsWith(".xlsx") && !["xlsx", "ods", "pdf"].includes(format) && !spreadsheetTextConversion(input))) {
        try { output = await (await import("./retained-spreadsheet-conversion.js")).retainSpreadsheetConversion(storage, source, context, format, stem, nextColon < 0 ? undefined : convertSpec.slice(nextColon + 1), plainTableConversion(input) ? input.toLowerCase().endsWith(".md") ? "markdown" : "text" : input.toLowerCase().endsWith(".csv") ? "csv" : "xlsx"); }
        catch (error) {
          signal.throwIfAborted(); stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
          messages.length = 0; break;
        }
      } else if (format === "rtf" && input.toLowerCase().endsWith(".odt")) {
        try { output = await (await import("./retained-odt-rtf.js")).retainOdtRtf(storage, source, context); }
        catch (error) {
          signal.throwIfAborted();
          stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
          messages.length = 0; break;
        }
      } else if (format === "rtf") {
        try {
          output = await (await import("./retained-docx-rtf.js")).retainDocxRtf(storage, source, context, limits.maxOutputBytes);
        } catch (error) {
          signal.throwIfAborted();
          stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
          messages.length = 0; break;
        }
      } else if (pptxConversion(input) || wordPackage || openDocumentConversion(input) || spreadsheetTextConversion(input)) {
        const document = (format === "pdf" || format === "odt") && !pptxConversion(input) ? new (await import("./retained-office-blocks.js")).RetainedOfficeBlocks(storage, signal) : undefined;
        if (document) {
          document.preserveTextCase = format === "odt";
          document.preserveHiddenText = format === "odt";
          document.retainTableNotes = format === "odt";
        }
        const docx = format === "docx" && openDocumentConversion(input) ? new (await import("./retained-odt-docx-parts.js")).OdtDocxParts(storage, signal) : undefined;
        const presentationMetadata = format === "docx" && pptxConversion(input) ? {...docxMetadata} : undefined;
        let text: SofficeSnapshot;
        try { text = pptxConversion(input) ? await (await import("./retained-pptx.js")).retainPptxText(storage, source, context, { format, title: stem, docxMetadata: presentationMetadata, filterOptions: nextColon < 0 ? undefined : convertSpec.slice(nextColon + 1) }) : wordPackage ? await (await import("./retained-docx-text.js")).retainDocxText(storage, source, {...context, inputPath: resolvePath(cwd, input)}, format === "txt" ? "\n" : "\n\n", format === "html" || format === "docx" ? { format, title: stem } : undefined, document, format === "odt" ? "all" : format === "pdf" ? "inline" : undefined, undefined, format === "odt" ? 12 : 0, format === "pdf") : spreadsheetTextConversion(input) ? await (await import("./retained-xlsx.js")).retainXlsxText(storage, source, context) : await (await import("./retained-odt.js")).retainOdtText(storage, source, context, document ? { blocks: document, inputPath: format === "pdf" && input.toLowerCase().endsWith(".odt") ? resolvePath(cwd, input) : undefined, filterOptions: format === "pdf" && nextColon >= 0 ? convertSpec.slice(nextColon + 1) : undefined } : docx ? { docx } : format === "html" ? { htmlTitle: stem } : { paragraphSeparator: format === "txt" ? "\n" : "\n\n", plainText: format === "txt" }); }
        catch (error) {
          signal.throwIfAborted();
          stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
          messages.length = 0; break;
        }
        // Parsing above validates the archive before reusing its retained bytes.
        // Rebuilding a same-format save would discard parts outside the body.
        if (format === "docx" && input.toLowerCase().endsWith(".docx")) output = source;
        else if (format === "docx" || document) {
          let archive;
          try {
            const sourceOdt = document && format === "pdf" && (wordPackage || input.toLowerCase().endsWith(".odt"))
              ? await (await import("./pdf-add-stream.js")).retainPdfSource(storage, source, context, resolvePath(cwd, input), wordPackage, filterOptions) : undefined;
            archive = document ? format === "odt" ? await (await import("./retained-odt-writer.js")).retainTextOdt(storage, document, signal) : await (await import("./retained-pdf.js")).retainTextPdf(storage, document, document.snapshot(), document.documentTitle, {...context, inputPath: resolvePath(cwd, input)}, filterOptions, 1, undefined, 0, sourceOdt) : await (await import("./retained-docx.js")).retainOfficeXml(storage, (async function* () {
            for (let offset = 0; offset < text.size; offset += 16384) {
              signal.throwIfAborted();
              yield new Uint8Array(await storage.read(text.position + offset, Math.min(16384, text.size - offset)));
            }
          })(), signal, docx ? { documentPath: "word/document.xml", metadata: docx.metadata, resources: docx.parts() } : presentationMetadata ? { documentPath: "word/document.xml", metadata: presentationMetadata } : undefined); }
          catch (error) {
            signal.throwIfAborted();
            stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
            messages.length = 0; break;
          }
          const position = storage.allocate(archive.size);
          let written = 0;
          for await (const bytes of archive.read()) {
            signal.throwIfAborted(); await storage.write(position + written, bytes); written += bytes.length;
          }
          output = { position, size: archive.size };
        } else if (format === "html" || format === "pdf") output = text;
        else {
          const prefix = (isWordPackage(input) || (!explicitFilter && input.toLowerCase().endsWith(".odt"))) && format === "txt" ? Uint8Array.of(0xef, 0xbb, 0xbf) : new Uint8Array();
          const position = storage.allocate(prefix.length + text.size + 1);
          await storage.write(position, prefix);
          for (let offset = 0; offset < text.size; offset += 16384) {
            signal.throwIfAborted();
            await storage.write(position + prefix.length + offset, new Uint8Array(await storage.read(text.position + offset, Math.min(16384, text.size - offset))));
          }
          await storage.write(position + prefix.length + text.size, Uint8Array.of(10));
          output = { position, size: prefix.length + text.size + 1 };
        }
      } else if ((input.toLowerCase().endsWith(".csv") && format === "pdf") || (input.toLowerCase().endsWith(".ods") && (format === "csv" || format === "xlsx" || format === "pdf" || format === "html")) || (input.toLowerCase().endsWith(".xlsx") && (format === "xlsx" || format === "ods" || format === "pdf"))) {
        const position = storage.allocate(0);
        let size = 0;
        try {
          await (await import("./spreadsheet.js")).convertSpreadsheetStream({ kind: "range", filename: input, source: {
            size: source.size,
            async read(offset, maximum) {
              signal.throwIfAborted();
              return new Uint8Array(await storage.read(source.position + offset, Math.min(16384, maximum, source.size - offset)));
            }
          } }, { kind: "stream", sink: { async write(chunk) {
            for (let offset = 0; offset < chunk.length; offset += 16384) {
              signal.throwIfAborted();
              const part = chunk.subarray(offset, offset + 16384);
              await storage.append(part); size += part.length;
            }
          } } }, format, nextColon < 0 ? undefined : convertSpec.slice(nextColon + 1), signal, { fs, directory: cwd });
          output = { position, size };
          if (format === "pdf" && filterOptions) {
            const pdf = new Uint8Array(size);
            for (let offset = 0; offset < size; offset += 16384) {
              signal.throwIfAborted();
              pdf.set(await storage.read(position + offset, Math.min(16384, size - offset)), offset);
            }
            signal.throwIfAborted();
            const bytes = (await import("./pdf-filter.js")).applyPdfFilter(pdf, filterOptions);
            const filteredPosition = storage.allocate(bytes.length);
            for (let offset = 0; offset < bytes.length; offset += 16384) {
              signal.throwIfAborted();
              await storage.write(filteredPosition + offset, bytes.subarray(offset, offset + 16384));
            }
            output = { position: filteredPosition, size: bytes.length };
          }
        } catch (error) {
          signal.throwIfAborted();
          stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
          // Earlier successful conversions remain publishable, as in the byte API.
          messages.length = 0;
          break;
        }
      } else if (input.toLowerCase().endsWith(".rtf") || input.toLowerCase().endsWith(".md") || format === "html" || format === "docx" || format === "pdf") {
        const rich = input.toLowerCase().endsWith(".rtf"), writerText = format === "pdf" && input.toLowerCase().endsWith(".txt");
        const rtf = rich ? richText ??= new (await import("./retained-rtf.js")).RetainedRtfText(storage, signal) : undefined;
        const text = rtf ?? (writerText ? txt : plain), parsed = rich ? parsedRtf : parsedPlain;
        let retained = parsed.get(source);
        try {
          if (!retained) {
            retained = rtf ? await rtf.retain(source.position, source.size, format === "pdf", format === "html", format === "docx", format === "txt")
              : await text.retain(source.position, source.size, writerText, input.toLowerCase().endsWith(".md"));
            if (rtf?.hasPageReferences) {
              const pages = rtf.referencePages;
              let layout = await rtf.retain(source.position, source.size, true, false, false, false, pages);
              for (let pass = 0; pass < 16; pass++) {
                await (await import("./retained-pdf.js")).retainTextPdf(storage, rtf, layout, stem, context);
                if (!rtf.pageReferencesChanged) break;
                if (pass === 15) throw new Error("RTF page references did not converge");
                layout = await rtf.retain(source.position, source.size, true, false, false, false, pages);
              }
              retained = format === "pdf" ? layout : await rtf.retain(source.position, source.size, false, format === "html", format === "docx", format === "txt", pages);
            }
            parsed.set(source, retained);
          }
        } catch (error) {
          signal.throwIfAborted();
          stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
          messages.length = 0; break;
        }
        const snapshot = retained;
        async function* chunks() {
          if (format !== "html") { yield* text.stream(snapshot, rich && format === "txt" ? "\n" : "\n\n"); yield Uint8Array.of(10); return; }
          yield encoder.encode(`<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${escapeHtmlText(stem)}</title></head><body>\n`);
          const noteCounters = {footnote: 0, endnote: 0};
          async function* styledText(styles: ReturnType<RetainedRtfText["styles"]>, stream: (range: {readonly start: number; readonly length: number}) => AsyncIterable<Uint8Array>) {
            const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            let uri: SofficeSnapshot | undefined;
            for await (const run of styles) {
              if (run.noteId) {
                if (uri) { yield encoder.encode("</a>"); uri = undefined; }
                const kind = run.noteKind!;
                const label = (await import("./docx-footnotes.js")).formatNoteCounter(++noteCounters[kind], kind === "endnote" ? "lowerRoman" : "decimal");
                yield encoder.encode(htmlNoteAnchor(kind, run.noteId, label));
                continue;
              }
              if (uri && (uri.position !== run.uri?.position || uri.size !== run.uri.size)) {
                yield encoder.encode("</a>"); uri = undefined;
              }
              if (run.uri && !uri) {
                uri = run.uri;
                yield encoder.encode('<a href="');
                for (let offset = 0; offset < uri.size; offset += 16384) {
                  signal.throwIfAborted();
                  yield encoder.encode(escapeHtmlText(decoder.decode(await storage.read(uri.position + offset, Math.min(16384, uri.size - offset)), {stream: true})));
                }
                yield encoder.encode(escapeHtmlText(decoder.decode()) + '">');
              }
              if (run.image) {
                const {position, size, width, height} = run.image;
                const signature = await storage.read(position, 1);
                yield encoder.encode(`<img src="data:image/${signature[0] === 255 ? "jpeg" : "png"};base64,`);
                // Multiples of three keep padding confined to the final bounded chunk.
                for (let offset = 0; offset < size; offset += 12288) {
                  await yieldTurn(signal);
                  const bytes = await storage.read(position + offset, Math.min(12288, size - offset));
                  yield encoder.encode(btoa(String.fromCharCode(...bytes)));
                }
                yield encoder.encode(`" width="${width * 96 / 72}" height="${height * 96 / 72}">`);
                continue;
              }
              const fontFamily = editableFontFamily(run.fontFamily);
              yield encoder.encode(`<span style="color:#${run.color};font-size:${run.size}pt${fontFamily ? `;font-family:&quot;${escapeHtmlText(fontFamily)}&quot;` : ""}">` + (run.bold ? "<b>" : "") + (run.italic ? "<i>" : "") + (run.underline === 1 ? "<u>" : "") + (run.strike === true ? "<s>" : ""));
              for await (const bytes of stream(run)) yield encoder.encode(escapeHtmlText(decoder.decode(bytes, { stream: true })).replaceAll("\n", "<br>"));
              yield encoder.encode(escapeHtmlText(decoder.decode()) + (run.strike === true ? "</s>" : "") + (run.underline === 1 ? "</u>" : "") + (run.italic ? "</i>" : "") + (run.bold ? "</b>" : "") + "</span>");
            }
            if (uri) yield encoder.encode("</a>");
          }
          for (let block = 0; block < snapshot.count; block++) {
            const table = rtf ? await rtf.table(snapshot, block) : undefined;
            if (table) {
              yield encoder.encode("<table>\n");
              for (let row = 0; row < table.rows; row++) {
                yield encoder.encode("  <tr>");
                for (let cell = 0; cell < table.columns; cell++) {
                  yield encoder.encode("<td>");
                  yield* styledText(table.styles(row, cell), range => table.streamCell(row, cell, range));
                  yield encoder.encode("</td>");
                }
                yield encoder.encode("</tr>\n");
              }
              yield encoder.encode("</table>\n");
              continue;
            }
            const tag = await text.isHeading(snapshot, block) ? "h1" : "p", decoder = new TextDecoder("utf-8", { ignoreBOM: true });
            const alignment = rtf ? await rtf.alignment(snapshot, block) : undefined;
            const indent = rtf ? await rtf.indent(snapshot, block) : undefined;
            const widows = rtf ? await rtf.widowControl(snapshot, block) ? 2 : 1 : undefined;
            const spacing = rtf ? await rtf.paragraphSpacing(snapshot, block) : undefined;
            const lineSpacing = rtf ? await rtf.lineSpacing(snapshot, block) : undefined;
            const css = [alignment ? `text-align:${alignment}` : "", indent?.left ? `margin-left:${indent.left}pt` : "", indent?.right ? `margin-right:${indent.right}pt` : "", indent?.firstLine ? `text-indent:${indent.firstLine}pt` : "", spacing ? `margin-top:${spacing.before}pt` : "", spacing ? `margin-bottom:${spacing.after}pt` : "", rich && (!lineSpacing || lineSpacing.rule === "auto") ? `line-height:${(lineSpacing?.line ?? 240) / 240 * 100}%` : rich && lineSpacing?.rule === "atLeast" ? `line-height:${lineSpacing.line / 20}pt` : "", rtf ? `page-break-inside:${await rtf.keepLines(snapshot, block) ? "avoid" : "auto"}` : "", rtf ? `page-break-after:${await rtf.keepNext(snapshot, block) ? "avoid" : "auto"}` : "", widows === undefined ? "" : `widows:${widows};orphans:${widows}`].filter(Boolean).join(";");
            yield encoder.encode(`<${tag}${css ? ` style="${css}"` : ""}>`);
            if (rtf) yield* styledText(rtf.styles(snapshot, block), range => rtf.streamBlock(snapshot, block, range));
            else for await (const bytes of text.streamBlock(snapshot, block)) yield encoder.encode(escapeHtmlText(decoder.decode(bytes, { stream: true })));
            yield encoder.encode(escapeHtmlText(decoder.decode()) + `</${tag}>\n`);
          }
          if (rtf) for (const kind of ["footnote", "endnote"] as const) {
            const part = await rtf.notePart(snapshot, kind);
            if (part) for (let offset = 0; offset < part.size; offset += 16384) {
              signal.throwIfAborted();
              yield new Uint8Array(await storage.read(part.position + offset, Math.min(16384, part.size - offset)));
            }
          }
          yield encoder.encode("</body></html>\n");
        }
        // Metadata reads may allocate in the same backing store. Reserve the
        // complete encoded range first so publication and later inputs are contiguous.
        let archive;
        try {
          archive = format === "docx" ? await (await import("./retained-docx.js")).retainTextDocx(storage, text, snapshot, signal) : format === "pdf" ? await (await import("./retained-pdf.js")).retainTextPdf(storage, text, snapshot, stem, context, nextColon < 0 ? undefined : convertSpec.slice(nextColon + 1)) : undefined;
        } catch (error) {
          signal.throwIfAborted();
          stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
          messages.length = 0;
          break;
        }
        const outputChunks = archive ? () => archive.read() : chunks;
        let size = archive?.size ?? 0;
        if (!archive) for await (const bytes of outputChunks()) {
          signal.throwIfAborted(); size += bytes.length;
          if (!Number.isSafeInteger(size)) throw new FsError("EFBIG");
        }
        const position = storage.allocate(size); let written = 0;
        for await (const bytes of outputChunks()) {
          if (bytes.length > size - written) throw new FsError("EIO", { message: "Text encoder exceeded its measured size" });
          for (let offset = 0; offset < bytes.length; offset += 16384) {
            signal.throwIfAborted(); await storage.write(position + written + offset, bytes.subarray(offset, offset + 16384));
          }
          written += bytes.length;
        }
        if (written !== size) throw new FsError("EIO", { message: "Text encoder returned fewer bytes than measured" });
        output = { position, size };
      }
      const textEncoding = format === "txt" && explicitFilter === "Text" ? (await import("./encoded-text.js")).textEncodings[(filterOptions?.split(",")[0] ?? "").toUpperCase()] : undefined;
      if (textEncoding && textEncoding !== "76") {
        const decoder = new TextDecoder(), encoder = (await import("./starcalc-csv.js")).starCalcCsvEncoder(textEncoding), position = storage.allocate(0);
        let offset = 0, size = 0;
        do {
          signal.throwIfAborted();
          const chunk = await storage.read(output.position + offset, Math.min(16384, output.size - offset));
          offset += chunk.length;
          const bytes = encoder.encode(decoder.decode(chunk, { stream: offset < output.size }));
          for (let start = 0; start < bytes.length; start += 16384) {
            signal.throwIfAborted();
            await storage.append(bytes.subarray(start, start + 16384));
          }
          size += bytes.length;
        } while (offset < output.size);
        output = { position, size };
      } else if (format === "txt" && (explicitFilter === "Text" || !explicitFilter && input.toLowerCase().endsWith(".rtf")) &&
        ![".xlsx", ".csv", ".ods", ".pptx", ".odp"].some(extension => input.toLowerCase().endsWith(extension))) {
        const prefix = new Uint8Array(await storage.read(output.position, Math.min(3, output.size)));
        if (!(prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf)) {
          const position = storage.allocate(output.size + 3);
          await storage.write(position, Uint8Array.of(0xef, 0xbb, 0xbf));
          for (let offset = 0; offset < output.size; offset += 16384) {
            signal.throwIfAborted();
            await storage.write(position + 3 + offset, new Uint8Array(await storage.read(output.position + offset, Math.min(16384, output.size - offset))));
          }
          output = { position, size: output.size + 3 };
        }
      }
      if (format === "txt" && explicitFilter === "Text (encoded)") {
        try {
          const encode = (await import("./encoded-text.js")).encodedTextEncoder(filterOptions), position = storage.allocate(0);
          let offset = 0, size = 0;
          do {
            signal.throwIfAborted();
            const chunk = await storage.read(output.position + offset, Math.min(16384, output.size - offset));
            offset += chunk.length;
            const bytes = encode(chunk, offset < output.size);
            for (let start = 0; start < bytes.length; start += 16384) {
              signal.throwIfAborted();
              await storage.append(bytes.subarray(start, start + 16384));
            }
            size += bytes.length;
          } while (offset < output.size);
          output = {position, size};
        } catch (error) {
          signal.throwIfAborted();
          stderr = `Error: conversion failed: ${error instanceof Error ? error.message : String(error)}\n`;
          messages.length = 0; break;
        }
      }
      if (format === "txt" && (!explicitFilter || explicitFilter === "Text") &&
        ![".xlsx", ".csv", ".ods", ".pptx", ".odp"].some(extension => input.toLowerCase().endsWith(extension))) {
        const encode = (await import("./encoded-text.js")).localeTextEncoder(context.env, filterOptions);
        if (encode) {
          const position = storage.allocate(0);
          let offset = 0, size = 0;
          do {
            signal.throwIfAborted();
            const chunk = await storage.read(output.position + offset, Math.min(16384, output.size - offset));
            offset += chunk.length;
            const bytes = encode(chunk, offset < output.size);
            await storage.append(bytes);
            size += bytes.length;
          } while (offset < output.size);
          output = { position, size };
        }
      }
      sources.set(path, output);
      if (original.get(path) === output) pending.delete(path); else pending.set(path, output);
      const filter = explicitFilter || (format === "odt" ? "writer8" : format === "rtf" ? "Rich Text Format" : format === "csv" ? "Text - txt - csv (StarCalc)" : format === "pdf"
        ? [".xlsx", ".csv", ".ods"].some(extension => input.toLowerCase().endsWith(extension)) ? "calc_pdf_Export"
          : [".pptx", ".odp"].some(extension => input.toLowerCase().endsWith(extension)) ? "impress_pdf_Export" : "writer_pdf_Export"
        : format === "ods" ? "calc8" : `${format}_Export`);
      messages.push(`convert ${input} -> ${path} using filter : ${filter}\n`);
    }
    if (stderr) await writeBytes(context.stderr, encoder.encode(stderr), signal);
    for (const message of messages) chargeOutput(encoder.encode(message).length);
    for (const message of messages) await writeBytes(context.stdout, encoder.encode(message), signal);
    for (const [path, source] of pending) {
      chargeOutput(source.size);
      const directory = resolvePath(path, "..");
      try { await mkdirFusePath(fs,directory, { recursive: true, signal }); } catch { signal.throwIfAborted(); }
      const chunks = (async function* () {
        for (let offset = 0; offset < source.size; offset += 16384) {
          signal.throwIfAborted();
          yield new Uint8Array(await storage.read(source.position + offset, Math.min(16384, source.size - offset)));
        }
      })();
      await publish(context, path, chunks, source.size);
    }
    return { exitCode: stderr ? 1 : 0 };
  });
}

async function publish(context: Context, path: string, chunks: AsyncIterable<Uint8Array>, size: number): Promise<void> {
  const {signal}=context,fs=scopeFuseFileSystem(context.fs,()=>{},signal);
  context.registerCleanup?.(()=>fs.destroy());
  let failed=false;
  try{
    if(!fs.publish)throw new FsError("ENOTSUP",{path});
    const target=await resolveFusePublicationTarget(fs,path,{signal}),expected=target.entry;
    if(expected&&expected.attr.type!=="file")throw new FsError("EISDIR",{path});
    if(expected&&expected.attr.revision===undefined)throw new FsError("ENOTSUP",{path});
    // Paged reads can flush dirty scratch pages. Finish them before publication
    // holds the quota mutation queue; its producer must only read sealed bytes.
    let source: AsyncIterable<Uint8Array>;
    // Match the retained page cache ceiling without requiring scratch for small outputs.
    if (size <= 1024 * 1024) {
      const buffered = new Uint8Array(size);
      let offset = 0;
      for await (const bytes of chunks) {
        await writeFileOutput(context, bytes, async () => {});
        buffered.set(bytes, offset); offset += bytes.length;
      }
      source = (async function* () {
        for (let offset = 0; offset < buffered.length; offset += 16384) yield buffered.subarray(offset, offset + 16384);
      })();
    } else {
      if (!fs.createAnonymous || !fs.write) throw new FsError("ENOTSUP", { path });
      const parent = await resolveFusePath(fs, resolvePath(context.cwd, context.env.TMPDIR || "."), { signal });
      const file = await fs.createAnonymous(parent.ino, 0o600, { signal });
      let position = 0;
      for await (const bytes of chunks) {
        await writeFileOutput(context, bytes, async () => {});
        for (let offset = 0; offset < bytes.length;) {
          const count = await fs.write(file.ino, file.fh, BigInt(position), bytes.subarray(offset), { signal });
          if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - offset) throw new FsError("EIO", { path });
          offset += count; position += count;
        }
      }
      await fs.flush?.(file.ino, file.fh, { signal });
      source = (async function* () {
        for (let offset = 0; offset < size;) {
          signal.throwIfAborted();
          const maximum = Math.min(16384, size - offset);
          const bytes = await fs.read(file.ino, file.fh, BigInt(offset), maximum, { signal });
          if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > maximum) throw new FsError("EIO", { path });
          offset += bytes.length;
          yield bytes;
        }
      })();
    }
    await fs.publish(target.parent,target.name,source,{expected:expected?.attr.revision??null,ancestors:target.ancestors,
      preserveIdentity:expected!==undefined,...(expected?.attr.mode===undefined?{}:{mode:expected.attr.mode&0o7777}),signal});
  }catch(error){failed=true;throw error;}
  finally{await fs.destroy().catch(error=>{if(!failed)throw error;});}
}
