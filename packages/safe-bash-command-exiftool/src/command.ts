import { renameFusePath } from "@poe-code/safe-fs/core";
import { tagOutputExtension } from "./tag-output.js";
import { renderDiff } from "./diff.js";
import { Plot } from "./plot.js";
import { importRecords } from "./imports.js";
import { matchesTag } from "./selectors.js";
import { formatDate } from "./date-format.js";
import { listFormats } from "./formats.js";
import { listGroups } from "./groups.js";
import { encodeLatin } from "./latin.js";
import {removeFusePath, type FuseRevision, statFusePath, resolveFusePath, readFuseFileStream, accessFusePath, type ResolvedFusePath} from "@poe-code/safe-fs/core";
import { inspectNetpbm } from "./netpbm.js";
import { inspectGif } from "./gif.js";
import { inspectJpeg2000, inspectJpeg2000Codestream } from "./jpeg2000.js";
import { inspectPcx } from "./pcx.js";
import { inspectDjvu } from "./djvu.js";
import { inspectBmp } from "./bmp.js";
import { inspectContainerOrWebp } from "./containers.js";
import { systemTags } from "./system-tags.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { commandRuntimeIdentity, getCommandArguments, type CommandDefinition } from "safe-bash-contracts/command";
import { FsError } from "safe-bash-contracts/errors";
import { readBytes, writeBytes, withInputByteBudget } from "safe-bash-contracts/io";
import { createOutputOperation, type OutputOperation } from "safe-bash-contracts/output";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { parseArguments, parseTemplate, type EchoMessage, type Invocation } from "./arguments.js";
import { inspectPng, editPng, type MetadataTag } from "./png.js";
import { inspectXmpFile, editXmp, xmpWriteTags, structureXmpTags, scanXmp } from "./xmp.js";
import { inspectTiff, editTiff, tiffWriteTags } from "./tiff.js";
import { inspectJpeg, editJpeg, createExv, jpegWriteTags } from "./jpeg.js";
import { readJpegMetadata } from "./jpeg-input.js";
import { renderHtmlDump } from "./html-dump.js";
import { getPdf } from "#pdf";
import { Publication } from "./publication.js";
import { Resources, ResourceLimitError, type ResourceLimits } from "./resources.js";
import { geotagAssignments } from "./geotag.js";
import { escapeValue, unescapeValue } from "./escaping.js";
import { encodeJsonScalar, printable } from "./scalar.js";
import { exiftoolRegistry } from "./registry.js";
import { isNumericShift } from "./shifts.js";
import { CsvTable } from "./csv.js";
import { expandArgfiles } from "./argfiles.js";
import { virtualPath, outputPath } from "./paths.js";
import { sortFiles } from "./file-order.js";
import { filterExtensions } from "./extension-filter.js";
import { encodeJsonTagValue, renderPresentation, sortTags, textTagGroup, textTagId, textTagLabel, xmlHeader } from "./presentation.js";

export interface ExiftoolCommandOptions { readonly replace?: boolean; readonly limits?: Partial<ResourceLimits> }
function preferredTiffPage(a: MetadataTag, b: MetadataTag): MetadataTag {
  // Embedded TIFF pages may share a container chunk index.
  const aFirst = a.index < b.index || a.index === b.index && a.instance < b.instance;
  const first = aFirst ? a : b;
  const last = aFirst ? b : a;
  // These descriptive tags use the last page; image fields prefer IFD0.
  if (last.group !== "IFD0" && first.group === "IFD0" &&
    last.name !== "Artist" && last.name !== "Copyright" && last.name !== "Software" && last.name !== "ModifyDate") return first;
  return last;
}
function selected(tags: readonly MetadataTag[], names: readonly string[], excluded: ReadonlySet<string>, duplicates: boolean, resources: Resources, listItem?: number, valueConvTags: readonly number[] = [], struct = false, json?: Invocation): MetadataTag[] {
  if (struct) tags = structureXmpTags(tags, names, resources);
  resources.admit("work", tags.length + names.length * (valueConvTags.length + 1));
  resources.admit("retained", tags.length * 32);
  // The complete Canon recipe is an explicitly requested binary block.
  if (!names.some(name => name.toLowerCase().split(":").at(-1) === "canonvrd")) tags = tags.filter(tag => tag.name !== "CanonVRD");
  const requested = names.length ? names : [...new Set(tags.map(tag => tag.name))];
  const requestedExtent = requested.reduce((sum, name) => sum + name.length + 1, 0);
  const tagExtent = tags.reduce((sum, tag) => sum + tag.name.length + 1, 0);
  // Includes per-predicate lowercasing/comparison and every transient matching
  // array, plus selected output references. Admit before the multiplicative loop.
  resources.admit("work", tags.length * requestedExtent + tagExtent * requested.length * 2);
  resources.admit("retained", requested.length * (128 + tags.length * 16));
  const values: MetadataTag[] = [];
  const exclusions = [...excluded];
  resources.admit("work", exclusions.reduce((sum, name) => sum + name.length + 1, 0) * tags.length * requested.length);
  for (const [index, name] of requested.entries()) {
    const first = values.length;
    // Raw XMP packets require their own selector; group reads expose parsed tags.
    const packet = name.toLowerCase().split(":").at(-1) === "xmp";
    // Alternate tags require their explicit FileN selector, even with -a.
    const matching = tags.filter(tag => (!tag.fileGroup || name.slice(0, 6).toLowerCase() === tag.fileGroup.toLowerCase() + ":") && matchesTag(name, tag, resources) && (packet || !tag.binary || tag.name !== "XMP") && !exclusions.some(exclusion => matchesTag(exclusion, tag, resources)));
    resources.admit("work", matching.length);
    resources.admit("retained", matching.length * 128);
    const groups = new Map<string, MetadataTag[]>();
    for (const tag of matching) {
      resources.admit("work", tag.name.length + 16);
      resources.admit("retained", tag.name.length * 2 + 64);
      const key = (tag.document ?? 1) + ":" + tag.name;
      const group = groups.get(key);
      if (group) group.push(tag); else groups.set(key, [tag]);
    }
    for (const instances of groups.values()) {
      const spiffResolution = instances.find(tag => tag.group === "SPIFF" && (tag.name === "ResolutionUnit" || tag.name === "XResolution" || tag.name === "YResolution"));
      if (duplicates || name.includes(":")) {
        // Family-1 JSON has one key per group: PNG text uses its last instance.
        let pngText: MetadataTag | undefined;
        if (json?.groupFamily === 1) {
          resources.admit("work", instances.length * 2);
          for (const tag of instances) if (tag.group === "PNG" &&
            (tag.chunkType === "tEXt" || tag.chunkType === "zTXt" || tag.chunkType === "iTXt")) pngText = tag;
        }
        // Preferred resolution precedes the original duplicates.
        if (spiffResolution) values.push(spiffResolution);
        for (const tag of instances) if (tag.group === "Photoshop") values.push(tag);
        for (const tag of instances) if (tag.group !== "Photoshop" && tag !== spiffResolution &&
          (!pngText || tag.group !== "PNG" || tag === pngText)) values.push(tag);
        continue;
      }
      let chosen = instances[instances.length - 1]!;
      if (chosen.name === "PDFVersion" && instances.some(tag => tag.rawName === "%PDF")) {
        chosen = instances.find(tag => tag.group === "PDF" && tag.rawName === "Version")
          ?? instances.find(tag => tag.group === "XMP-pdf") ?? instances[0]!;
      } else if (chosen.group === "PDF" && chosen.name !== "PDFVersion" && chosen.name !== "CreateDate" && chosen.name !== "ModifyDate") {
        chosen = instances.find(tag => tag.group.startsWith("XMP-")) ?? chosen;
      }
      if (chosen.group.startsWith("IFD")) chosen = preferredTiffPage(instances.find(tag => tag.group === "IFD0") ?? chosen, chosen);
      values.push(spiffResolution ?? chosen);
    }
    if (valueConvTags.includes(index)) {
      resources.admit("retained", (values.length - first) * 512);
      for (let i = first; i < values.length; i++) values[i] = { ...values[i]!, numeric: true };
    }
  }
  if (json && json.groupFamily === undefined) {
    // Qualified selectors can select several pages for the same JSON key.
    // Resolve them in source order before rendering discards duplicate keys.
    resources.admit("work", values.reduce((sum, tag) => sum + tag.name.length + tag.group.length + 1, 0));
    resources.admit("retained", values.reduce((sum, tag) => sum + tag.name.length * 2 + 64, 0));
    const pages = new Map<string, number>();
    let kept = 0;
    for (const tag of values) {
      if (tag.group.startsWith("IFD")) {
        const previous = pages.get(tag.name);
        if (previous !== undefined) {
          values[previous] = preferredTiffPage(values[previous]!, tag);
          continue;
        }
        pages.set(tag.name, kept);
      }
      values[kept++] = tag;
    }
    values.length = kept;
  }
  if (listItem !== undefined) {
    resources.admit("work", values.length);
    let kept = 0;
    for (const tag of values) {
      if (!tag.listValues) { values[kept++] = tag; continue; }
      const value = tag.listValues.at(listItem);
      if (value === undefined) continue;
      resources.admit("work", value.length * 3 + 1);
      resources.admit("retained", value.length * 3 + 512);
      const item = { ...tag, value, raw: new TextEncoder().encode(value) };
      delete item.listValues;
      delete item.printValue;
      values[kept++] = item;
    }
    values.length = kept;
  }
  return values;
}
const exifPrintConversions: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Orientation: {
    "1": "Horizontal (normal)", "2": "Mirror horizontal", "3": "Rotate 180", "4": "Mirror vertical",
    "5": "Mirror horizontal and rotate 270 CW", "6": "Rotate 90 CW",
    "7": "Mirror horizontal and rotate 90 CW", "8": "Rotate 270 CW"
  },
  ResolutionUnit: { "1": "None", "2": "inches", "3": "cm" }
};
function convertWriteAssignments(invocation: Invocation, resources: Resources): { warnings: string[]; invalidNumeric: boolean } {
  const warnings: string[] = [];
  let invalidNumeric = false;
  for (let index = 0; index < invocation.assignments.length; index++) {
    const assignment = invocation.assignments[index]!;
    let value = assignment.value;
    if (invocation.escapeC) value = unescapeValue(value, "c", resources);
    if (invocation.escape) value = unescapeValue(value, invocation.escape, resources);
    if (value !== assignment.value || invocation.numeric) invocation.assignments[index] = { ...assignment, value, numeric: invocation.numeric || assignment.numeric === true };
  }
  resources.admit("work", invocation.assignments.length * 1024);
  resources.admit("retained", invocation.assignments.length * 1024);
  let accepted = 0;
  let originalIndex = 0;
  for (const assignment of invocation.assignments) {
    for (const source of invocation.sources) if (source.after === originalIndex) source.after = accepted;
    originalIndex++;
    if (assignment.name === "FocalLength" && assignment.numeric && assignment.operation === "set" && assignment.value !== "") {
      resources.admit("work", assignment.value.length);
      if (!isNumericShift(assignment.value)) {
        warnings.push("Not a floating point number for ExifIFD:FocalLength");
        invalidNumeric = true;
        continue;
      }
    }
    const conversions = exifPrintConversions[assignment.name];
    if (!conversions || assignment.numeric || assignment.value === "" || assignment.operation !== "set") {
      invocation.assignments[accepted++] = assignment;
      continue;
    }
    resources.admit("work", assignment.value.length * 16);
    resources.admit("retained", assignment.value.length * 2);
    const value = assignment.value.toLowerCase();
    const converted = Object.entries(conversions).find(([, label]) => label.toLowerCase() === value);
    if (converted) invocation.assignments[accepted++] = { ...assignment, value: converted[0] };
    else {
      warnings.push("Can't convert IFD0:" + assignment.name + " (not in PrintConv)");
    }
  }
  for (const source of invocation.sources) if (source.after === originalIndex) source.after = accepted;
  invocation.assignments.length = accepted;
  return { warnings, invalidNumeric };
}
function printConverted(tags: readonly MetadataTag[], invocation: Invocation, resources: Resources): readonly MetadataTag[] {
  const separator = invocation.separator ?? (invocation.binary ? "\n" : !invocation.numeric ? invocation.listJoin : undefined);
  if ((invocation.numeric || invocation.binary) && !invocation.escape && separator === undefined) return tags;
  resources.admit("work", tags.length * (invocation.valueConvTags.length + 1) * 64);
  resources.admit("retained", tags.length * 512);
  return tags.map(tag => {
    if (!invocation.numeric && !invocation.binary && !tag.numeric) {
      if (tag.printValue !== undefined) tag = { ...tag, value: tag.printValue };
      else {
        const conversions: Readonly<Record<string, string>> | undefined = tag.group === "JFIF" && tag.name === "ResolutionUnit"
          ? { "0": "None", "1": "inches", "2": "cm" }
          : /^IFD\d+$/.test(tag.group) ? exifPrintConversions[tag.name] : undefined;
        if (conversions) tag = { ...tag, value: conversions[tag.value] ?? "Unknown (" + tag.value + ")" };
      }
    }
    if (separator !== undefined && tag.listValues) {
      const extent = tag.listValues.reduce((sum, value) => sum + value.length, 0) + Math.max(0, tag.listValues.length - 1) * separator.length;
      resources.admit("work", extent + tag.listValues.length);
      resources.admit("decoded", extent * 2);
      resources.admit("retained", extent * 5 + 512);
      const joined = { ...tag, value: tag.listValues.join(separator) };
      if (invocation.separator !== undefined || invocation.binary) { joined.raw = new TextEncoder().encode(joined.value); delete joined.listValues; }
      tag = joined;
    }
    if (invocation.dateFormat !== undefined && !invocation.numeric && !invocation.binary && !tag.numeric && (tag.name.includes("Date") || tag.name === "LastPrinted")) {
      tag = { ...tag, value: formatDate(tag.value, invocation.dateFormat, resources) };
    }
    if (!invocation.escape || invocation.csv || invocation.xml || invocation.html) return tag;
    return { ...tag, value: escapeValue(tag.value, invocation.escape, resources),
      ...(tag.listValues ? { listValues: tag.listValues.map(value => escapeValue(value, invocation.escape!, resources)) } : {}) };
  });
}
function inspectMetadata(bytes: Uint8Array, file: string, resources: Resources, composite: boolean, fast?: 1 | 2, unknown = false, extractEmbedded = false): readonly MetadataTag[] {
  const extension = file.slice(file.lastIndexOf(".") + 1).toUpperCase();
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return inspectPng(bytes, resources, composite, fast === 2).tags;
  if (bytes[0] === 255 && bytes[1] === 216) return inspectJpeg(bytes, resources, composite, undefined, unknown, extractEmbedded).tags;
  if (fast) throw new Error("Fast extraction is currently supported only for PNG and JPEG");
  if ((bytes[0] === 0xff && bytes[1] === 0x4f) || extension === "J2C" || extension === "J2K" || extension === "JPC") return inspectJpeg2000Codestream(bytes, resources, composite);
  if ((bytes[0] === 65 && bytes[1] === 84 && bytes[2] === 38 && bytes[3] === 84) || extension === "DJVU" || extension === "DJV") return inspectDjvu(bytes, resources, composite);
  if (extension === "JP2" || extension === "JPEG2000" || (bytes[4] === 106 && bytes[5] === 80 && bytes[6] === 32 && bytes[7] === 32)) return inspectJpeg2000(bytes, resources, composite);
  if (bytes[0] === 80 && (bytes[1] === 52 || bytes[1] === 53 || bytes[1] === 54)) return inspectNetpbm(bytes, resources, composite);
  if (bytes[0] === 66 && bytes[1] === 77) return inspectBmp(bytes, resources, composite);
  if (bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70) return inspectGif(bytes, resources, composite);
  if ((bytes[0] === 10 && bytes[1]! <= 5) || extension === "PCX") return inspectPcx(bytes, resources, composite);
  if (extension === "PDF" || (bytes[0] === 37 && bytes[1] === 80 && bytes[2] === 68 && bytes[3] === 70 && bytes[4] === 45)) return getPdf().inspectPdf(bytes, resources).tags;
  if ((bytes[0] === 73 && bytes[1] === 73 && bytes[2] === 42 && bytes[3] === 0) || (bytes[0] === 77 && bytes[1] === 77 && bytes[2] === 0 && bytes[3] === 42)) return inspectTiff(bytes, resources).tags;
  if (extension === "XMP") return inspectXmpFile(bytes, resources).tags;
  const container = inspectContainerOrWebp(bytes, extension, resources, composite);
  if (!container) throw new Error("Format reader not yet supported");
  return container.tags;
}

export function createExiftoolCommand(options: ExiftoolCommandOptions = {}): CommandDefinition {
  const limits = Object.freeze({ ...options.limits });
  return Object.freeze({
    name: "exiftool", runtimeIdentity: commandRuntimeIdentity,
    description: "Inspect and edit admitted image, PDF and XMP metadata through virtual files",
    execute: withInputByteBudget(async context => {
      let budgetFailure: { reason: unknown } | undefined;
      const checkBudget = () => {
        if (budgetFailure) throw budgetFailure.reason;
        try { context.checkBudget?.(); }
        catch (reason) { budgetFailure = { reason }; throw reason; }
      };
      checkBudget();
      const resources = new Resources({ ...limits, signal: context.signal }, checkBudget, context.memoryBudget);
      let publication = new Publication({ ...context, checkBudget });
      const retainedInputs: ResolvedFusePath[] = [];
      let stdout: OutputOperation | undefined, stderr: OutputOperation | undefined;
      let failed = false, failure: unknown;
      let closing: Promise<void> | undefined;
      const cleanup = (): Promise<void> => {
        closing ??= (async () => {
          const results = await Promise.allSettled([publication.close().finally(async () => {
            const forgotten = await Promise.allSettled(retainedInputs.splice(0).map(entry => entry.forget()));
            const failure = forgotten.find(result => result.status === "rejected");
            if (failure?.status === "rejected") throw failure.reason;
          }), stdout?.close(), stderr?.close()]);
          const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
          try { resources.close(); } catch (reason) { failures.push(reason); }
          if (failures.length) {
            if (failed) failures.unshift(failure);
            throw new AggregateError(failures, "ExifTool invocation and cleanup failed");
          }
        })();
        return closing;
      };
      context.registerCleanup?.(cleanup);
      try {
        stdout = createOutputOperation(context, context.stdout);
        stderr = createOutputOperation(context, context.stderr);
        let args: readonly string[] = context.args;
        let nextArgument = 0;
        let files = 0;
        const run = async () => {
        let latinOutput = false;
        let report: string[] | undefined;
        const output = async (text: string, error = false): Promise<void> => {
          resources.admit("work", text.length * 2);
          resources.admit("output", shellValueByteLength(text));
          resources.admit("retained", text.length * 5 + (report && !error ? 64 : 0));
          if (report && !error) { report.push(text); return; }
          await writeBytes(error ? stderr!.output : stdout!.output, (latinOutput && !error ? encodeLatin(text, resources) : new TextEncoder().encode(text)), context.signal);
        };
        if (context.args.length === 1 && ["--help", "-help", "-?"].includes(context.args[0]!)) {
          nextArgument = args.length;
          await output(`Usage: exiftool [OPTIONS] [-TAG...] FILE...
       exiftool --help | -help | -?

Inspect and edit the supported metadata subset in virtual files.
Standalone help reads no files and never invokes host ExifTool.

Examples:
  exiftool -j image.png
  exiftool -n -s3 -ImageWidth image.png
  exiftool -Title=Example image.png
  exiftool -Title= -overwrite_original image.png
  exiftool -j -- --help
  exiftool -listg
  exiftool -listg1
  exiftool -listd

Formats:
  PBM/PGM/PPM: binary Netpbm header dimensions only; no pixel decoding or writing.
  BMP: Windows V3 header dimensions only; no pixel decoding or writing.
  PNG: dimensions, text metadata and timestamps; admitted tag writes.
  JPEG: dimensions, selected EXIF tags and comments; admitted tag writes.
  JPEG 2000 (JP2/J2C): boxed and raw header dimensions only; no pixel decoding or writing.
  PCX: header dimensions only; no raster decoding or writing.
  TIFF: selected EXIF metadata reads/writes; image offsets are preserved.
  XMP: selected RDF properties; UTF-8 sidecar reads/writes.
  PDF: selected Info/XMP edits and -all= metadata deletion (not redaction).
  GIF: logical-screen dimensions only; no frame decoding or writing.
  WebP, DOCX, PPTX, XLSX, ODT, ODS, ODP, EPUB: limited metadata inspection only.
  Other formats fail explicitly; this is not full upstream compatibility.

Options:
  -j, -json       JSON extraction; -csv for CSV extraction
  -TAG           Select an admitted tag; -TAG=VALUE writes, -TAG= deletes
  -u / -U        Include unregistered JPEG EXIF ASCII tags
  -sort          Sort descriptions (tag names with -s); --sort disables sorting
  -n, -s3        Numeric conversion, values-only output
  -overwrite_original  Replace without creating the default FILE_original backup
  --             Remaining arguments are literal file names
  -              Read stdin once; edits write binary stdout unless -o is set
  -o PATH        Write to a VFS file, directory or %d%f%-c.%e format; - for stdout
  -w[+][!] EXT/FMT  Write text reports; + appends, ! replaces, +! truncates once
  -@ FILE        Read arguments from a virtual UTF-8 file
  -listf         List supported extensions without files; -l adds descriptions
  -listd         List supported deletable metadata groups without files
  -listwf        List writable extensions without files; -l adds descriptions
  -ver, --version  Report the reference ExifTool version

Limits:
  No host files, user config code, directory scanning or stay_open protocol.
  Unsupported flags, tags and editing operations are refused.
  SDK limits bound cumulative input, decoded, retained and output bytes,
  work, arguments, files and argument-file depth; quotas default to unlimited.
  Configure maxInputBytes, maxOutputBytes, maxWork and other limits through
  exiftoolCommands({ limits }); cancellation and output budgets apply to help.
`);
          return { exitCode: 0 };
        }
        if (context.args.length === 1 && (context.args[0] === "-ver" || context.args[0] === "--version")) {
          nextArgument = args.length;
          await output(exiftoolRegistry.source.version + "\n");
          return { exitCode: 0 };
        }
        const messages: EchoMessage[] = [];
        const echo = async (status?: number): Promise<void> => {
          for (const message of messages) {
            if ((message.number <= 2) !== (status === undefined)) continue;
            resources.admit("work", message.text.length * 2 + 1);
            resources.admit("retained", message.text.length * 4 + 2);
            // Echo is literal argv text, independent of metadata escaping/charset.
            const text = status === undefined ? message.text : message.text.replaceAll("${status}", String(status));
            const length = text.length + 1;
            resources.admit("work", length * 2);
            resources.admit("output", length * 3);
            resources.admit("retained", length * 5);
            await writeBytes(message.number === 2 || message.number === 4 ? stderr!.output : stdout!.output,
              new TextEncoder().encode(text + "\n"), context.signal);
            context.signal.throwIfAborted();
          }
        };
        let pausePrompt: Uint8Array | undefined;
        const finish = async (exitCode: number) => {
          await echo(exitCode);
          if (pausePrompt) {
            await writeBytes(stderr!.output, pausePrompt, context.signal);
            for await (const chunk of readBytes(context.stdin, context.signal)) {
              resources.admit("input", chunk.byteLength);
              resources.admit("work", 1);
              if (chunk.byteLength) break;
              await yieldTurn(context.signal);
            }
          }
          return { exitCode };
        };
        let invocation;
        let argumentError: string | undefined;
        try {
          if (!nextArgument) {
          const carrier = getCommandArguments(context);
          for (let index = 0; index < carrier.values.length; index++) {
            const extent = shellValueByteLength(carrier.values[index]!);
            resources.admit("decoded", context.args[index]!.length * 2);
            resources.admit("retained", extent + 128);
            resources.admit("work", extent * 4);
            const bytes = carrier.bytes(index)!;
            try {
              if (new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) !== context.args[index]) throw new Error("Argv Unicode mismatch");
            } catch { throw new Error("Only qualified UTF-8 argv is currently supported"); }
          }
          args = await expandArgfiles(context.args, context, publication, resources);
          }
          invocation = parseArguments(args, { ...resources.limits, maxFiles: resources.limits.maxFiles - files }, messages, nextArgument);
          nextArgument = invocation.nextArgument ?? args.length;
          files += invocation.files.length * (invocation.alternateFiles.length + 1) + Number(invocation.diff !== undefined) + Number(invocation.geotag !== undefined);
        } catch (error) {
          if (budgetFailure) throw budgetFailure.reason;
          if (resources.memoryFailure) throw resources.memoryFailure.reason;
          context.signal.throwIfAborted();
          if (error instanceof ResourceLimitError || (error instanceof Error && error.name === "BudgetExceededError") || (error instanceof FsError && error.code === "EFBIG")) throw error;
          argumentError = error instanceof Error ? error.message : String(error);
        }
        if (invocation?.pause) {
          const prompt = "-- press any key --";
          resources.admit("work", prompt.length * 2);
          resources.admit("output", prompt.length);
          resources.admit("retained", prompt.length);
          pausePrompt = new TextEncoder().encode(prompt);
        }
        await echo();
        if (!invocation) {
          nextArgument = args.length;
          await output("Error: " + argumentError + "\n", true);
          return await finish(1);
        }
        if (invocation.listGroups !== undefined) {
          for (const line of listGroups(invocation.listGroups, resources)) await output(line);
          return await finish(0);
        }
        if (invocation.listFormats) {
          for (const line of listFormats(invocation.listFormats, invocation.long, resources)) await output(line);
          return await finish(0);
        }
        filterExtensions(invocation, resources);
        if (invocation.deleteOriginal) {
          await publication.track(async () => {
            resources.admit("retained", invocation.files.length * 64);
            const backups = new Map<string, FuseRevision>();
            for (const file of invocation.files) {
              const path = virtualPath(context.cwd, file, resources);
              resources.admit("work", path.length + 64);
              resources.admit("retained", path.length * 2 + 256);
              const backup = path + "_original";
              const original = await statFusePath(context.fs, path, { signal: context.signal, followFinal: false });
              if (original.type !== "file") throw new Error("Only regular VFS files are admitted");
              try {
                const stored = await statFusePath(context.fs, backup, { signal: context.signal, followFinal: false });
                if (stored.type !== "file") throw new Error("Only regular VFS backups are admitted");
                if (!stored.revision) throw new FsError("ENOTSUP");
                backups.set(backup, stored.revision);
              } catch (error) {
                if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
              }
            }
            // Admit summary storage, output and deletion work before any mutation.
            resources.admit("work", 128 + backups.size * 64);
            resources.admit("retained", 512);
            const report = invocation.quiet ? [] : [String(invocation.files.length).padStart(5), " image files found\n",
              String(backups.size).padStart(5), backups.size ? " original files deleted\n" : " original files found\n"];
            resources.admit("output", report.reduce((size, part) => size + part.length, 0));
            const bytes = new TextEncoder().encode(report.join(""));
            for (const [path, revision] of backups) {
              checkBudget();
              context.signal.throwIfAborted();
              await removeFusePath(context.fs, path, { signal: context.signal, expected: revision });
            }
            await writeBytes(stdout!.output, bytes, context.signal);
          });
          return await finish(0);
        }
        if (invocation.restoreOriginal) {
          await publication.track(async () => {
            resources.admit("retained", invocation.files.length * 64);
            const restores = new Map<string, string>();
            for (const file of invocation.files) {
              const path = virtualPath(context.cwd, file, resources);
              resources.admit("work", path.length + 64);
              resources.admit("retained", path.length * 2 + 256);
              const backup = path + "_original";
              const original = await statFusePath(context.fs, path, { signal: context.signal, followFinal: false });
              if (original.type !== "file") throw new Error("Only regular VFS files are admitted");
              try {
                const stored = await statFusePath(context.fs, backup, { signal: context.signal, followFinal: false });
                if (stored.type !== "file") throw new Error("Only regular VFS backups are admitted");
                restores.set(path, backup);
              } catch (error) {
                if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
              }
            }
            // Admit the complete report and rename work before changing any file.
            resources.admit("work", 128 + restores.size * 64);
            resources.admit("retained", 512);
            const report = invocation.quiet ? [] : ["    ", String(invocation.files.length), " image files found\n",
              "    ", String(restores.size), restores.size ? " image files restored from original\n" : " original files found\n"];
            resources.admit("output", report.reduce((size, part) => size + part.length, 0));
            const bytes = new TextEncoder().encode(report.join(""));
            for (const [path, backup] of restores) {
              checkBudget();
              context.signal.throwIfAborted();
              await renameFusePath(context.fs, backup, path, { signal: context.signal });
            }
            await writeBytes(stdout!.output, bytes, context.signal);
          });
          return await finish(0);
        }
        latinOutput = invocation.latin && !invocation.json && !invocation.xml && invocation.htmlDump === undefined;
        const { warnings, invalidNumeric } = convertWriteAssignments(invocation, resources);
        if (invocation.quiet < 2) for (const warning of warnings) await output("Warning: " + warning + "\n", true);
        if (warnings.length && !invalidNumeric && !invocation.assignments.length && !invocation.sources.length) {
          if (!invocation.quiet) await output("Nothing to do.\n", true);
          return await finish(1);
        }
        const json: string[] = [];
        const php: string[] = [];
        const xml: string[] = [];
        const plot = invocation.plot ? new Plot(resources) : undefined;
        const csv = invocation.csv ? new CsvTable(resources, invocation.missing, invocation.tags.filter(name => !invocation.excludedTags.has(name.toLowerCase())), invocation.csvDelimiter) : undefined;
        const assignment = invocation.assignments.length === 1 ? invocation.assignments[0] : undefined;
        if (assignment?.operation === "add" && Object.hasOwn(exiftoolRegistry.scalarShiftErrorGroups, assignment.name) && !isNumericShift(assignment.value)) {
          if (invocation.quiet < 2) await output("Warning: Shift value for " + exiftoolRegistry.scalarShiftErrorGroups[assignment.name] + ":" + assignment.name + " is not a number\n", true);
          if (!invocation.quiet) await output("Nothing to do.\n", true);
          return await finish(1);
        }
        const canonVrd = invocation.tags.some(name => name.toLowerCase().split(":").at(-1) === "canonvrd");
        const acquire = async (file: string, allowDirectory = false, metadataOnly = false) => {
          const path = file === "-" ? "-" : virtualPath(context.cwd, file, resources);
          const resolved = file === "-" ? undefined : await publication.track(async () => {
            const entry = await resolveFusePath(context.fs, path, {signal: context.signal, followFinal: false});
            retainedInputs.push(entry); return entry;
          });
          const original = resolved?.attr;
          if (allowDirectory && original?.type === "directory") {
            resources.admit("work", 1);
            resources.admit("retained", 256);
            return { path, original, bytes: new Uint8Array(0) };
          }
          if (original && original.type !== "file") throw new Error("Only regular VFS files are admitted");
          const originalSize = original ? Number(original.size) : undefined;
          if (originalSize !== undefined && !Number.isSafeInteger(originalSize)) throw new RangeError("ExifTool input size exceeds supported address space");
          if (original) {
            resources.admit("input", originalSize!);
            // A single ordinary read is cheaper when the file fits one I/O chunk.
            if (metadataOnly && originalSize! > 65536) {
              const bytes = await publication.track(() => readJpegMetadata(context.fs, path, resolved!, resources, canonVrd));
              return { path, original, bytes };
            }
            resources.admit("retained", originalSize! * 32 + 256);
            resources.admit("decoded", originalSize! * 2);
            resources.admit("work", originalSize! * 20);
          }
          const bytes = await publication.track(async () => {
            const chunks: Uint8Array[] = [];
            let size = 0;
            const source = original ? readFuseFileStream(context.fs, path, { signal: context.signal }) : context.stdin;
            for await (const chunk of readBytes(source, context.signal)) {
              resources.admit("work", chunk.length + 64);
              if (original && chunk.length > originalSize! - size) throw new RangeError("ExifTool input grew beyond admitted size");
              if (!original) {
                resources.admit("input", chunk.length);
                resources.admit("retained", chunk.length * 32 + 256);
                resources.admit("decoded", chunk.length * 2);
                resources.admit("work", chunk.length * 20);
              }
              resources.admit("retained", chunk.length + 128);
              if (chunk.length) chunks.push(new Uint8Array(chunk));
              size += chunk.length;
            }
            resources.admit("retained", size);
            const result = new Uint8Array(size);
            let position = 0;
            for (const chunk of chunks) { result.set(chunk, position); position += chunk.length; }
            return result;
          });
          return { path, original, bytes };
        };
        if (invocation.geotag !== undefined) {
          try {
            const track = await acquire(invocation.geotag);
            invocation.assignments.push(...geotagAssignments(track.bytes, invocation.geotime!, resources));
          } catch (error) {
            if (budgetFailure) throw budgetFailure.reason;
            if (resources.memoryFailure) throw resources.memoryFailure.reason;
            context.signal.throwIfAborted();
            if (error instanceof ResourceLimitError || (error instanceof Error && error.name === "BudgetExceededError") || (error instanceof FsError && error.code === "EFBIG")) throw error;
            await output("Error: " + (error instanceof Error ? error.message : String(error)) + "\n", true);
            return await finish(1);
          }
        }
        let isoOrder: number[] | undefined;
        if (invocation.fileOrder === "ISO" || invocation.fileOrder === "-ISO") {
          resources.admit("retained", invocation.files.length * 8);
          isoOrder = [];
          for (const file of invocation.files) {
            await yieldTurn(context.signal);
            try {
              const { bytes } = await acquire(file);
              const tags = inspectMetadata(bytes, file, resources, invocation.composite, undefined, invocation.unknown);
              resources.admit("work", tags.length);
              isoOrder.push(Number(tags.find(tag => tag.name === "ISO")?.value));
            } catch (error) {
              if (budgetFailure) throw budgetFailure.reason;
              if (resources.memoryFailure) throw resources.memoryFailure.reason;
              context.signal.throwIfAborted();
              if (error instanceof ResourceLimitError || (error instanceof Error && error.name === "BudgetExceededError") || (error instanceof FsError && error.code === "EFBIG")) throw error;
              // The normal file pass reports unreadable operands once.
              isoOrder.push(NaN);
            }
          }
        }
        sortFiles(invocation, resources, isoOrder);
        const errorFiles: string[] = [];
        const errorPath = invocation.errorFile ? virtualPath(context.cwd, invocation.errorFile.file, resources) : undefined;
        if (errorPath !== undefined) {
          for (const file of invocation.files) if (file !== "-" && virtualPath(context.cwd, file, resources) === errorPath) {
            await output("Error: Error list would overwrite an input file - " + invocation.errorFile!.file + "\n", true);
            return await finish(1);
          }
        }
        const imports = new Map<string, ReturnType<typeof importRecords>>();
        const importing = invocation.sources.some(source => source.format !== "copy");
        const writing = invalidNumeric || invocation.assignments.length > 0 || invocation.sources.length > 0 || invocation.destination !== undefined;
        const binaryOutput = writing && (invocation.files.includes("-") || invocation.destination === "-");
        let errors = 0, updated = 0, created = 0, copied = 0, directories = 0, unchanged = 0, read = 0, textRead = 0, reports = 0, appended = 0;
        const inputPaths = new Set<string>();
        if (invocation.tagOut || invocation.textOut !== undefined) for (const operand of invocation.files) {
          const source = invocation.sourceFile === undefined ? operand : outputPath(invocation.sourceFile, operand, 0, resources).path;
          resources.admit("retained", 64);
          inputPaths.add(virtualPath(context.cwd, source, resources));
          resources.admit("retained", 64);
          inputPaths.add(virtualPath(context.cwd, operand, resources));
          for (const alternate of invocation.alternateFiles) {
            resources.admit("retained", 64);
            inputPaths.add(virtualPath(context.cwd, outputPath(alternate.file, source, 0, resources).path, resources));
          }
        }
        for (const [fileIndex, operand] of invocation.files.entries()) {
          let file = operand;
          await yieldTurn(context.signal);
          context.signal.throwIfAborted();
          let tags: readonly MetadataTag[] = [];
          let dump: string | undefined;
          try {
            if (invocation.textOut !== undefined) resources.admit("retained", 64);
            report = invocation.textOut === undefined || plot ? undefined : [];
            if (invocation.sourceFile !== undefined) {
              file = outputPath(invocation.sourceFile, operand, 0, resources).path;
              if (file === "-") throw new Error("-srcfile requires an explicit VFS file");
            }
            if (invocation.destination !== undefined && invocation.destination !== "-") publication.nextFile(file, resources);
            const comparisonFile = invocation.diff === undefined ? undefined : invocation.diff.includes("%") ? outputPath(invocation.diff, file, 0, resources).path : invocation.diff;
            if (comparisonFile !== undefined && file !== "-" && virtualPath(context.cwd, file, resources) === virtualPath(context.cwd, comparisonFile, resources)) throw new Error("Diffing file with itself");
            const { path, original, bytes } = await acquire(file, invocation.listDirectory,
              !writing && comparisonFile === undefined && !invocation.verbose && invocation.htmlDump === undefined && !invocation.scanForXMP && !invocation.extractEmbedded);
            if (comparisonFile !== undefined) {
              const other = await acquire(comparisonFile);
              const compared: (readonly MetadataTag[])[] = [];
              for (const [name, input] of [[file, bytes], [comparisonFile, other.bytes]] as const) {
                let metadata = inspectMetadata(input, name, resources, invocation.composite, invocation.fast, invocation.unknown, invocation.extractEmbedded);
                if (invocation.scanForXMP) metadata = scanXmp(input, metadata, resources);
                resources.admit("work", metadata.length);
                resources.admit("retained", metadata.length * 32 + 256);
                const all = [...systemTags(name, input.length, metadata, invocation, resources), ...metadata];
                const values = selected(all, invocation.tags, invocation.excludedTags, true, resources, invocation.listItem, invocation.valueConvTags);
                // Diff follows extraction order within each group, independently of selector order.
                resources.admit("work", all.length + values.length * (1 + Math.ceil(Math.log2(values.length + 1))));
                resources.admit("retained", all.length * 64 + values.length * 16);
                const order = new Map(all.map((tag, index) => [tag.raw, index]));
                values.sort((a, b) => (order.get(a.raw) ?? 0) - (order.get(b.raw) ?? 0));
                compared.push(printConverted(values, invocation, resources));
              }
              for (const line of renderDiff(file, comparisonFile, compared[0]!, compared[1]!, invocation, resources)) await output(line);
              read++;
              continue;
            }
            const exv = !bytes.length && file === "-" && (invocation.assignments.length > 0 || invocation.sources.length > 0);
            if (!bytes.length && !exv && original?.type !== "directory") throw new Error("File is empty");
            const extension = file.slice(file.lastIndexOf(".") + 1).toUpperCase();
            if (writing && ["DOCX", "PPTX", "XLSX"].includes(extension)) throw new Error("Writing of " + extension + " files is not yet supported");
            const isPdf = extension === "PDF" || (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d);
            const jpeg = exv || bytes[0] === 255 && bytes[1] === 216;
            const png = bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
            const tiff = bytes.length >= 4 && ((bytes[0] === 73 && bytes[1] === 73 && bytes[2] === 42 && bytes[3] === 0) || (bytes[0] === 77 && bytes[1] === 77 && bytes[2] === 0 && bytes[3] === 42));
            const xmp = extension === "XMP";
            if (writing) {
              if (!png && !isPdf && !jpeg && !tiff && !xmp) throw new Error("Format writer not yet supported");
              let assignments = invocation.assignments;
              if (invocation.sources.length) {
                assignments = [];
                let position = 0;
                const writable = (name: string) => xmp ? Object.hasOwn(xmpWriteTags, name) : tiff ? Object.hasOwn(tiffWriteTags, name) : isPdf ? getPdf().pdfWriteTags.has(name) : jpeg ? Object.hasOwn(jpegWriteTags, name) : Object.hasOwn(exiftoolRegistry.writeChunks, name);
                for (const source of invocation.sources) {
                  resources.admit("work", invocation.assignments.length + 1);
                  resources.admit("retained", invocation.assignments.length * 16 + 128);
                  assignments.push(...invocation.assignments.slice(position, source.after));
                  position = source.after;
                  if (source.format !== "copy") {
                    const key = source.format + ":" + source.file;
                    let records = imports.get(key);
                    if (!records) {
                      const input = await acquire(source.file);
                      records = importRecords(input.bytes, source.format, invocation.csvDelimiter, context.cwd, resources);
                      imports.set(key, records);
                    }
                    const record = records.get(path);
                    if (!record) throw new Error("No import record for file");
                    for (const assignment of record) {
                      if (writable(assignment.name) && (!source.tags.length || source.tags.some(name => matchesTag(name, assignment, resources))) && ![...invocation.excludedTags].some(name => matchesTag(name, assignment, resources))) assignments.push(assignment);
                    }
                    continue;
                  }
                  const sourceFile = source.file === "@" ? file : source.file.includes("%") ? outputPath(source.file, file, 0, resources).path : source.file;
                  let sourceBytes = bytes;
                  if (sourceFile !== file) {
                    try { sourceBytes = (await acquire(sourceFile)).bytes; }
                    catch (error) {
                      if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
                      await output("File '" + sourceFile + "' does not exist for -tagsFromFile option\n", true);
                      return await finish(1);
                    }
                  }
                  if (!sourceBytes.length) {
                    if (invocation.quiet < 2) await output("Warning: File is empty - " + sourceFile + "\nWarning: No writable tags set from " + sourceFile + "\n", true);
                    continue;
                  }
                  const srcTags = inspectMetadata(sourceBytes, sourceFile, resources, invocation.composite, undefined, invocation.unknown);
                  if (source.tags.length || !source.mappings.length) {
                    const values = selected(srcTags, source.tags, invocation.excludedTags, false, resources, invocation.listItem);
                    resources.admit("work", values.length * exiftoolRegistry.tags.length * 16);
                    resources.admit("retained", values.length * 128);
                    assignments.push(...values.filter(tag => writable(tag.name)).flatMap(tag => {
                      const list = xmp && ["Seq", "Bag"].includes(xmpWriteTags[tag.name]?.[2] ?? "") || isPdf && tag.name === "Keywords";
                      return (list && tag.listValues ? tag.listValues : [tag.value]).map(value => ({ name: tag.name, operation: "set" as const, value: jpeg && tag.group === "JFIF" && tag.name === "ResolutionUnit" ? String(Number(value) + 1) : value }));
                    }));
                  }
                  for (const mapping of source.mappings) {
                    let value = "";
                    for (const part of parseTemplate(mapping.template)) {
                      const tag = part.tag ? selected(srcTags, [part.tag], invocation.excludedTags, false, resources, invocation.listItem)[0] : undefined;
                      if (part.tag && !tag) throw new Error("Missing tag in copy template: " + part.tag);
                      const text = part.literal ?? tag!.value;
                      resources.admit("decoded", text.length * 2);
                      resources.admit("work", text.length + 1);
                      resources.admit("retained", text.length * 4 + 64);
                      value += text;
                    }
                    assignments.push({ name: mapping.name, operation: "set", value });
                  }
                }
                assignments.push(...invocation.assignments.slice(position));
              }
              const shiftWarnings: string[] = [];
              const nonNumericShift = invocation.quiet < 2 ? (name: string) => {
                resources.admit("retained", name.length * 2 + 16);
                shiftWarnings.push(name);
              } : undefined;
              const edited = exv ? createExv(assignments, resources) : !assignments.length ? bytes : xmp ? editXmp(bytes, assignments, resources) : tiff ? editTiff(bytes, assignments, resources) : jpeg ? editJpeg(bytes, assignments, resources) : isPdf ? getPdf().editPdf(bytes, assignments, resources) : editPng(bytes, assignments, resources, nonNumericShift, invocation.zip);
              for (const name of shiftWarnings) await output("Warning: Can't shift " + name + " (not a number) - " + file + "\n", true);
              resources.admit("retained", edited.length * 3);
              resources.admit("work", bytes.length);
              if (original && invocation.destination === undefined && !assignments.some(op => op.operation === "set" && op.value !== "") && edited.length === bytes.length && edited.every((byte, index) => byte === bytes[index])) { unchanged++; continue; }
              // Editors admit serialized output; only unchanged copies need admission here.
              if (edited === bytes) resources.admit("output", edited.length);
              const inPlace = invocation.overwrite === "in-place";
              if (invocation.destination === "-" || !original && invocation.destination === undefined) {
                await writeBytes(stdout!.output, edited, context.signal);
              } else if (invocation.destination !== undefined) {
                directories += await publication.output(invocation.destination, file, edited, resources, invocation.preserve ? original?.mtimeNs : undefined);
                if (assignments.length) created++; else copied++;
              } else if (original) {
                await publication.track(() => accessFusePath(context.fs, path, 2, { signal: context.signal }));
                if (invocation.overwrite === "backup") {
                  const backup = path + "_original";
                  let existing = false;
                  try { await publication.track(() => statFusePath(context.fs, backup, { signal: context.signal, followFinal: false })); existing = true; }
                  catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
                  if (!existing) {
                    resources.admit("output", bytes.length);
                    await publication.publish(backup, bytes, null, false);
                  }
                }
                await publication.publish(path, edited, original, inPlace, invocation.preserve ? original.mtimeNs : undefined);
                updated++;
              }
              continue;
            }
            if (invocation.verbose) {
              if (!jpeg) throw new Error("Verbose output currently requires JPEG text extraction");
              const inspected = inspectJpeg(bytes, resources, invocation.composite, file, invocation.unknown, invocation.extractEmbedded);
              tags = inspected.tags;
              await output(inspected.verbose);
            } else tags = original?.type === "directory" ? [] : inspectMetadata(bytes, file, resources, invocation.composite, invocation.fast, invocation.unknown, invocation.extractEmbedded);
            if (invocation.scanForXMP) tags = scanXmp(bytes, tags, resources);
            if (invocation.htmlDump !== undefined) dump = renderHtmlDump(bytes, file, invocation.htmlDump, resources);
            tags = [...systemTags(original?.type === "directory" ? path : file, original?.type === "file" ? Number(original.size) : bytes.length, tags, invocation, resources), ...tags];
            for (const source of invocation.alternateFiles) {
              const alternateFile = outputPath(source.file, file, 0, resources).path;
              if (alternateFile === "-") throw new Error("Alternate sources require an explicit VFS file");
              let alternate;
              try { alternate = await acquire(alternateFile); }
              catch (error) {
                if (error instanceof FsError && error.code === "ENOENT") continue;
                throw error;
              }
              let metadata = inspectMetadata(alternate.bytes, alternateFile, resources, invocation.composite, invocation.fast, invocation.unknown, invocation.extractEmbedded);
              if (invocation.scanForXMP) metadata = scanXmp(alternate.bytes, metadata, resources);
              const system = systemTags(alternateFile, alternate.bytes.length, metadata, invocation, resources);
              resources.admit("work", metadata.length + system.length);
              resources.admit("retained", (metadata.length + system.length) * 544 + tags.length * 8);
              tags = [...tags, ...[...system, ...metadata].map(tag => ({ ...tag, fileGroup: source.group }))];
            }
          } catch (error) {
            report = undefined;
            if (budgetFailure) throw budgetFailure.reason;
            if (resources.memoryFailure) throw resources.memoryFailure.reason;
            context.signal.throwIfAborted();
            if (error instanceof ResourceLimitError || (error instanceof Error && error.name === "BudgetExceededError") || (error instanceof FsError && error.code === "EFBIG")) throw error;
            errors++;
            if (errorPath !== undefined) {
              resources.admit("retained", 32);
              errorFiles.push(file);
            }
            const message = error instanceof FsError && error.code === "ENOENT" ? "File not found" : error instanceof Error ? error.message : String(error);
            await output("Error: " + message + " - " + file + "\n", true);
            continue;
          }
          read++;
          if (dump !== undefined) await output(dump);
          const rawChosen = selected(tags, invocation.tags, invocation.excludedTags, invocation.json || invocation.php ? invocation.groupFamily !== undefined : invocation.duplicates && !invocation.csv, resources, invocation.listItem, invocation.valueConvTags, invocation.struct, invocation.json ? invocation : undefined);
          sortTags(rawChosen, invocation, resources);
          const chosen = printConverted(rawChosen, invocation, resources);
          if (plot) { plot.add(chosen); continue; }
          if (invocation.tagOut) {
            let fileErrors = false;
            for (const tag of chosen) {
              await yieldTurn(context.signal);
              const extension = tagOutputExtension(tag, invocation, resources);
              if (extension === undefined) continue;
              const destination = outputPath(invocation.tagOut.format, file, 0, resources, undefined, tag.name, extension).path;
              const path = virtualPath(context.cwd, destination, resources);
              if (inputPaths.has(path)) {
                fileErrors = true;
                await output("Output file " + destination + " is an input file for " + file + "\n", true);
                continue;
              }
              let original;
              try { original = await publication.track(() => statFusePath(context.fs, path, { signal: context.signal, followFinal: false })); }
              catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
              if (original && invocation.tagOut.mode === "create") {
                fileErrors = true;
                await output("Output file " + destination + " already exists for " + file + "\n", true);
                continue;
              }
              if (original && original.type !== "file") throw new Error("Only regular VFS output files are admitted");
              resources.admit("work", (tag.name.length + tag.value.length) * 4);
              resources.admit("retained", (tag.name.length + tag.value.length) * 8 + 256);
              const raw = invocation.binary && (tag.binary || !invocation.latin && tag.chunkType === "iTXt");
              let text = tag.value;
              if (!invocation.binary) {
                const value = invocation.escapeC ? escapeValue(tag.value, "c", resources) : printable(tag.value, { ...resources.limits, signal: context.signal, quoteScalars: invocation.quoteScalars });
                text = textTagGroup(tag, invocation) + textTagId(tag, invocation, resources) + textTagLabel(tag.name, invocation, resources, tag.group) + value + "\n";
              }
              const length = raw ? tag.raw.length : latinOutput ? text.length : shellValueByteLength(text);
              const previousSize = original && invocation.tagOut.mode === "append" ? Number(original.size) : 0;
              resources.admit("output", previousSize + length);
              resources.admit("work", previousSize + length * 2);
              resources.admit("retained", previousSize + length * 2);
              const bytes = raw ? tag.raw : latinOutput ? encodeLatin(text, resources) : new TextEncoder().encode(text);
              let contents = bytes;
              if (original && invocation.tagOut.mode === "append") {
                const previous = await acquire(destination);
                if (previous.original?.revision !== original.revision || previous.bytes.length !== previousSize) throw new Error("ExifTool output changed while appending");
                contents = new Uint8Array(previousSize + bytes.length);
                contents.set(previous.bytes);
                contents.set(bytes, previousSize);
              }
              try { await publication.publish(path, contents, original ?? null, false); }
              catch (error) {
                if (!(error instanceof FsError) || error.code !== "EEXIST") throw error;
                fileErrors = true;
                await output("Output file " + destination + " already exists for " + file + "\n", true);
                continue;
              }
              if (original && invocation.tagOut.mode === "append") appended++;
              else reports++;
            }
            if (fileErrors) errors++;
            continue;
          }
          if (invocation.php || invocation.html || invocation.argFormat || invocation.xml || invocation.tab || invocation.tabular || invocation.template !== undefined) {
            const values = invocation.template !== undefined ? printConverted(selected(tags, [], invocation.excludedTags, false, resources, invocation.listItem), invocation, resources) : chosen;
            const rendered = renderPresentation(file, values, invocation, resources);
            if (typeof rendered !== "string") { await output(rendered.warning, true); continue; }
            if (invocation.php) php.push(rendered);
            else if (invocation.xml) xml.push(rendered);
            else await output(rendered);
            continue;
          }
          if (csv) { csv.add(file, chosen); continue; }
          const present = new Set<string>();
          if (invocation.missing) {
            resources.admit("retained", chosen.length * 64);
            for (const tag of chosen) {
              resources.admit("work", tag.name.length + 1);
              present.add(tag.name);
            }
            if (invocation.alternateFiles.length) {
              resources.admit("work", invocation.tags.length * chosen.length * 16);
              resources.admit("retained", invocation.tags.length * 64);
              for (const name of invocation.tags) {
                if (name.includes(":") && chosen.some(tag => matchesTag(name, tag, resources))) present.add(name);
              }
            }
            resources.admit("work", invocation.tags.reduce((sum, name) => sum + name.length + 1, 0));
          }
          const scalarOptions = { quoteScalars: invocation.quoteScalars, signal: context.signal,
            maxDecodedBytes: resources.limits.maxDecodedBytes, maxOutputBytes: resources.limits.maxOutputBytes, maxWork: resources.limits.maxWork, maxRetainedBytes: resources.limits.maxRetainedBytes };
          if (invocation.json) {
            const entries = ['  "SourceFile": ' + encodeJsonScalar(file, { ...scalarOptions, quoteScalars: true })];
            const tokens = new Set<string>(['"SourceFile"']);
            const primaryInstances = new Map<string, number>();
            if (invocation.groupFamily === 4) for (const tag of tags) {
              resources.admit("work", tag.name.length + 1);
              resources.admit("retained", tag.name.length * 2 + 64);
              primaryInstances.set(tag.name, Math.max(primaryInstances.get(tag.name) ?? 0, tag.instance));
            }
            for (const [index, tag] of chosen.entries()) {
              resources.admit("work", tag.name.length * 4);
              const name = invocation.groupFamily === 1 ? tag.group + ":" + tag.name : invocation.groupFamily === 3 ? (tag.document === undefined ? "Main" : "Doc" + tag.document) + ":" + tag.name : invocation.groupFamily === 4 ? (tag.instance === primaryInstances.get(tag.name) ? "" : "Copy" + (tag.instance + 1)) + ":" + tag.name : tag.name;
              const token = encodeJsonScalar(name, { ...scalarOptions, quoteScalars: true });
              if (tokens.has(token)) continue;
              tokens.add(token);
              resources.admit("work", tag.value.length * 4);
              const value = encodeJsonTagValue(tag, invocation, resources, rawChosen[index]!.value);
              entries.push("  " + token + ": " + value);
            }
            if (invocation.missing) for (const name of invocation.tags) {
              if (present.has(name) || invocation.excludedTags.has(name.toLowerCase())) continue;
              resources.admit("work", name.length * 4 + 1);
              const token = encodeJsonScalar((invocation.groupFamily === 4 ? ":" : "") + name, { ...scalarOptions, quoteScalars: true });
              if (tokens.has(token)) continue;
              tokens.add(token);
              entries.push("  " + token + ': "-"');
            }
            const record = "{\n" + entries.join(",\n") + "\n}";
            resources.admit("retained", record.length * 2);
            json.push(record);
          } else {
            if (!report && !invocation.binary && !invocation.quiet && (invocation.files.length > 1 || invocation.progress)) await output("======== " + file + (invocation.progress ? " [" + (fileIndex + 1) + "/" + invocation.files.length + "]" : "") + "\n");
            for (const tag of chosen) {
              if (invocation.binary) {
                // -b suppresses PrintConv, not ValueConv. tEXt's stored Latin-1
                // and tIME's packed fields therefore differ from output bytes.
                const converted = !tag.binary && (invocation.latin || tag.chunkType !== "iTXt");
                const extent = converted ? tag.value.length * 3 : tag.raw.length;
                resources.admit("work", extent);
                resources.admit("output", extent);
                if (converted) resources.admit("retained", extent);
                await writeBytes(stdout!.output, converted ? (invocation.latin ? encodeLatin(tag.value, resources) : new TextEncoder().encode(tag.value)) : tag.raw, context.signal);
              }
              else {
                resources.admit("work", (tag.name.length + tag.value.length) * 4);
                const value = invocation.escapeC ? escapeValue(tag.value, "c", resources) : printable(tag.value, scalarOptions);
                const group = textTagGroup(tag, invocation);
                await output(group + textTagId(tag, invocation, resources) + textTagLabel(tag.name, invocation, resources, tag.group) + value + "\n");
              }
            }
            if (invocation.missing && !invocation.binary) for (const name of invocation.tags) {
              if (!present.has(name) && !invocation.excludedTags.has(name.toLowerCase())) await output((invocation.groupFamily === 8 ? textTagGroup({ group: "" }, invocation) : "") + textTagLabel(invocation.groupFamily === 8 ? name.slice(name.lastIndexOf(":") + 1) : name, invocation, resources) + "-\n");
            }
            if (!invocation.binary) textRead++;
          }
          if (report) {
            resources.admit("work", invocation.textOut!.length + 8);
            resources.admit("retained", invocation.textOut!.length * 2 + 16);
            const format = invocation.textOut!.includes("%") ? invocation.textOut! : "%d%f." + invocation.textOut;
            const destination = outputPath(format, file, 0, resources).path;
            const path = virtualPath(context.cwd, destination, resources);
            resources.admit("work", report.length);
            const length = report.reduce((total, text) => total + text.length, 0);
            resources.admit("work", length * 2);
            resources.admit("retained", length * 5);
            const text = report.join("");
            report = undefined;
            const bytes = latinOutput ? encodeLatin(text, resources) : new TextEncoder().encode(text);
            try {
              if (inputPaths.has(path)) {
                errors++; read--; textRead--;
                await output("Error: Text output would overwrite an input file - " + file + "\n", true);
                continue;
              }
              await publication.report(path, bytes, invocation.appendTextOut ?? false, invocation.overwriteTextOut ?? false, resources);
            } catch (error) {
              if (!(error instanceof FsError) || error.code !== "EEXIST") throw error;
              errors++; read--; textRead--;
              await output("Output file " + destination + " already exists for " + file + "\n", true);
            }
          }
        }
        if (plot) {
          if (!plot.samples) {
            await output("Error: No numerical data to plot\n", true);
            return await finish(1);
          }
          const svg = plot.render();
          const bytes = new TextEncoder().encode(svg);
          if (invocation.textOut === undefined) await writeBytes(stdout!.output, bytes, context.signal);
          else {
            const path = virtualPath(context.cwd, invocation.textOut, resources);
            try { await publication.publish(path, bytes, null, false); reports++; }
            catch (error) {
              if (!(error instanceof FsError) || error.code !== "EEXIST") throw error;
              errors++;
              await output("Error: Output file " + invocation.textOut + " already exists\n", true);
            }
          }
          if (!invocation.quiet) {
            await output(String(read).padStart(5) + " image files read\n", true);
            if (invocation.textOut !== undefined) await output(String(reports).padStart(5) + " output files created\n", true);
          }
          return await finish(errors ? 1 : 0);
        }
        if (invocation.json && !writing) await output("[" + json.join(",\n") + "]\n");
        if (invocation.php) {
          await output("Array(" + php.join(",\n") + ");\n");
          if (!invocation.quiet && invocation.files.length > 1) await output(String(read).padStart(5) + " image files read\n", true);
        }
        if (invocation.xml) {
          const footer = "</rdf:RDF>\n";
          const length = xmlHeader.length + footer.length;
          resources.admit("output", length * 3);
          resources.admit("retained", length * 9);
          resources.admit("work", length * 2);
          await writeBytes(stdout!.output, new TextEncoder().encode(xmlHeader + xml.join("") + footer), context.signal);
        }
        if (csv) {
          await writeBytes(stdout!.output, (invocation.latin ? encodeLatin(csv.render(), resources) : new TextEncoder().encode(csv.render())), context.signal);
          if (!invocation.quiet && invocation.files.length > 1) await output(String(read).padStart(5) + " image files read\n", true);
        }
        if (!invocation.quiet && textRead && invocation.files.length > 1) await output(String(textRead).padStart(5) + " image files read\n");
        if (!invocation.quiet && invocation.tagOut && errors && read) await output(String(read).padStart(5) + " image files read\n");
        if (!invocation.quiet && errors && (invocation.tagOut !== undefined || invocation.textOut !== undefined || (invocation.long || invocation.errorFile && textRead > 0) && !invocation.json && invocation.files.length > 1)) await output(String(errors).padStart(5) + " files could not be read\n");
        if (invocation.textOut !== undefined) {
          resources.admit("work", publication.reports.size);
          for (const kind of publication.reports.values()) { if (kind === "created") reports++; else appended++; }
        }
        if (!invocation.quiet && (invocation.textOut !== undefined || invocation.tagOut !== undefined)) await output(String(reports).padStart(5) + " output files created\n");
        if (!invocation.quiet && appended) await output(String(appended).padStart(5) + " output files appended\n");
        if (!invocation.quiet && directories) await output(String(directories).padStart(5) + " directories created\n", binaryOutput);
        if (!invocation.quiet && created) await output(String(created).padStart(5) + " image files created\n", binaryOutput);
        if (!invocation.quiet && copied) await output(String(copied).padStart(5) + " image files copied\n", binaryOutput);
        if (!invocation.quiet && (updated || unchanged || writing && errors)) await output(String(updated).padStart(5) + " image files updated\n", binaryOutput || importing);
        if (!invocation.quiet && unchanged) await output(String(unchanged).padStart(5) + " image files unchanged\n", binaryOutput || importing);
        if (!invocation.quiet && writing && errors) await output(String(errors).padStart(5) + " files weren't updated due to errors\n", binaryOutput || importing);
        if (errorPath !== undefined && errorFiles.length) await publication.errorFile(errorPath, errorFiles, invocation.errorFile!.overwrite, resources);
        return await finish(errors ? 1 : 0);
        };
        let exitCode = 0;
        do {
          const result = await run();
          exitCode ||= result.exitCode;
          if (nextArgument < args.length) {
            await publication.close();
            publication = new Publication({ ...context, checkBudget });
          }
        } while (nextArgument < args.length);
        return { exitCode };
      } catch (error) { failed = true; failure = error; throw error; }
      finally { await cleanup(); const gc = (globalThis as { gc?: () => void }).gc; if (typeof gc === "function") { gc(); gc(); } }
    }),
  } satisfies CommandDefinition);
}

export const exiftoolCommand = createExiftoolCommand();
export function exiftoolCommands(options: ExiftoolCommandOptions = {}): VirtualShellPlugin {
  const command = createExiftoolCommand(options);
  return { name: "exiftool", setup(host) { host.commands.register(command, { replace: options.replace ?? false }); } };
}

export type ExiftoolCommandsOptions = ExiftoolCommandOptions;

export function createExiftoolCommands(options: ExiftoolCommandsOptions = {}): readonly CommandDefinition[] {
    return [createExiftoolCommand(options)];
}

export function evalSyncExiftool(
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (filePath: string) => Uint8Array | undefined,
  writeFileSync?: (filePath: string, bytes: Uint8Array) => boolean,
): string | undefined {
  try {
    for (let i = 0; i < opArgs.length; i++) {
      if (opArgs[i] === "-@" || opArgs[i]!.startsWith("-@")) return undefined;
    }
    const syncSignal = new AbortController().signal;
    const resources = new Resources({ signal: syncSignal });
    const invocation = parseArguments([...opArgs], resources.limits);
    if (invocation.nextArgument !== undefined) return undefined;
    if (invocation.geotag !== undefined) return undefined;
    // Plots aggregate files and route their diagnostics separately from the SVG.
    if (invocation.plot) return undefined;
    if (invocation.textOut !== undefined) return undefined;
    if (invocation.tagOut !== undefined) return undefined;
    // Alternate acquisition needs the bounded VFS path and its diagnostics.
    if (invocation.alternateFiles.length) return undefined;
    if (invocation.errorFile !== undefined) return undefined;
    // Pausing requires ordered stderr output and cancellable stdin.
    if (invocation.pause) return undefined;
    // Restoring consumes the backup through the asynchronous VFS rename path.
    if (invocation.restoreOriginal) return undefined;
    if (invocation.deleteOriginal) return undefined;
    // Directory entries require the asynchronous VFS stat path.
    if (invocation.listDirectory) return undefined;
    // Echo needs ordered stdout/stderr writes and the final command status.
    if (invocation.echo.length || invocation.diff !== undefined) return undefined;
    if (invocation.listGroups !== undefined) {
      let output = "";
      for (const line of listGroups(invocation.listGroups, resources)) {
        resources.admit("output", line.length);
        output += line;
      }
      return output;
    }
    const copySource = invocation.sources[0];
    if (invocation.sources.length > 1 || copySource && (copySource.format !== "copy" || copySource.mappings.length || copySource.file.includes("%") || copySource.file === "@" || invocation.assignments.length)) return undefined;
    filterExtensions(invocation, resources);
    let isoOrder: number[] | undefined;
    if (invocation.fileOrder === "ISO" || invocation.fileOrder === "-ISO") {
      resources.admit("retained", invocation.files.length * 8);
      isoOrder = [];
      for (const file of invocation.files) {
        const bytes = readFileSync?.(file);
        if (!bytes || !bytes.length || bytes.byteLength > 131072) return undefined;
        resources.admit("input", bytes.length);
        resources.admit("retained", bytes.length * 32 + 256);
        resources.admit("decoded", bytes.length * 2);
        resources.admit("work", bytes.length * 20);
        const tags = inspectMetadata(bytes, file, resources, invocation.composite, undefined, invocation.unknown);
        resources.admit("work", tags.length);
        isoOrder.push(Number(tags.find(tag => tag.name === "ISO")?.value));
      }
    }
    sortFiles(invocation, resources, isoOrder);
    if (invocation.listFormats) {
      let output = "";
      for (const line of listFormats(invocation.listFormats, invocation.long, resources)) {
        resources.admit("output", line.length);
        output += line;
      }
      return output;
    }
    if (convertWriteAssignments(invocation, resources).warnings.length) return undefined;
    const writing = invocation.assignments.length > 0 || invocation.sources.length > 0;
    // This shortcut returns Unicode strings; Latin1 requires the byte-capable path.
    if ((invocation.latin && !invocation.json && !invocation.xml) || invocation.binary) {
      return undefined;
    }
    // Timestamp preservation requires the VFS publication path.
    if (invocation.preserve && (writing || invocation.destination !== undefined)) return undefined;
    if (writing && !writeFileSync) {
      return undefined;
    }
    if (invocation.destination !== undefined && (!writing || invocation.destination === "-" || invocation.destination.includes("%") || invocation.destination.endsWith("/"))) {
      return undefined;
    }
    if ((invocation.csv || invocation.php && !invocation.quiet) && invocation.files.length > 1) {
      return undefined;
    }
    if (invocation.destination !== undefined && invocation.files.length > 1) {
      return undefined;
    }
    const stdinCount = invocation.files.filter(f => f === "-").length + (copySource?.file === "-" ? 1 : 0);
    if (stdinCount > 1) {
      return undefined;
    }
    let out = "";
    const emit = (text: string) => {
      out += text;
    };
    const json: string[] = [];
    const php: string[] = [];
    const xml: string[] = [];
    const csv = invocation.csv ? new CsvTable(resources, invocation.missing, invocation.tags.filter(name => !invocation.excludedTags.has(name.toLowerCase())), invocation.csvDelimiter) : undefined;
    let updated = 0, created = 0, unchanged = 0, textRead = 0;
    const pendingWrites: Array<{ path: string; bytes: Uint8Array }> = [];

    for (const [fileIndex, operand] of invocation.files.entries()) {
      const file = invocation.sourceFile === undefined ? operand : outputPath(invocation.sourceFile, operand, 0, resources).path;
      if (invocation.sourceFile !== undefined && file === "-") return undefined;
      const bytes = file === "-" ? inBytes : readFileSync?.(file);
      if (!bytes || !bytes.length || bytes.byteLength > 131072) return undefined;
      const extension = file.slice(file.lastIndexOf(".") + 1).toUpperCase();
      if (writing && (file === "-" || ["DOCX", "PPTX", "XLSX"].includes(extension))) return undefined;
      const isPdf = extension === "PDF" || (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d);
      const jpeg = bytes[0] === 255 && bytes[1] === 216;
      const png = bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
      if (!png && !isPdf && !jpeg) return undefined;
      if (writing) {
        let assignments = invocation.assignments;
        if (copySource) {
          const srcBytes = readFileSync?.(copySource.file);
          if (!srcBytes || !srcBytes.length || srcBytes.byteLength > 131072) return undefined;
          const srcIsPdf = srcBytes.length >= 5 && srcBytes[0] === 0x25 && srcBytes[1] === 0x50 && srcBytes[2] === 0x44 && srcBytes[3] === 0x46;
          const srcJpeg = srcBytes[0] === 255 && srcBytes[1] === 216;
          const srcPng = srcBytes.length >= 8 && srcBytes[0] === 137 && srcBytes[1] === 80 && srcBytes[2] === 78 && srcBytes[3] === 71;
          if (!srcIsPdf && !srcJpeg && !srcPng) return undefined;
          const srcTags = srcJpeg ? inspectJpeg(srcBytes, resources, invocation.composite).tags : srcIsPdf ? getPdf().inspectPdf(srcBytes, resources).tags : inspectPng(srcBytes, resources, invocation.composite).tags;
          const values = selected(srcTags, copySource.tags, invocation.excludedTags, false, resources, invocation.listItem);
          assignments = values.filter(tag => isPdf ? getPdf().pdfWriteTags.has(tag.name) : jpeg ? Object.hasOwn(jpegWriteTags, tag.name) : Object.hasOwn(exiftoolRegistry.writeChunks, tag.name)).map(tag => ({ name: tag.name, operation: "set" as const, value: jpeg && tag.group === "JFIF" && tag.name === "ResolutionUnit" ? String(Number(tag.value) + 1) : tag.value }));
        }
        let shiftWarning = false;
        const edited = jpeg ? editJpeg(bytes, assignments, resources) : isPdf ? getPdf().editPdf(bytes, assignments, resources) : editPng(bytes, assignments, resources, () => { shiftWarning = true; }, invocation.zip);
        // This shortcut has no stderr; defer before committing pending writes.
        if (shiftWarning && invocation.quiet < 2) return undefined;
        if (invocation.destination === undefined && !assignments.some(op => op.operation === "set" && op.value !== "") && edited.length === bytes.length && edited.every((byte, index) => byte === bytes[index])) {
          unchanged++;
          continue;
        }
        if (invocation.destination === undefined) {
          if (invocation.overwrite === "backup") {
            const backup = file + "_original";
            if (!readFileSync?.(backup)) {
              pendingWrites.push({ path: backup, bytes });
            }
          }
          pendingWrites.push({ path: file, bytes: edited });
          updated++;
        } else {
          if (readFileSync?.(invocation.destination)) return undefined;
          pendingWrites.push({ path: invocation.destination, bytes: edited });
          created++;
        }
        continue;
      }
      if (invocation.fast && !png && !jpeg) return undefined;
      if (invocation.verbose && !jpeg) return undefined;
      const inspected = jpeg ? inspectJpeg(bytes, resources, invocation.composite, invocation.verbose ? file : undefined, invocation.unknown, invocation.extractEmbedded) : undefined;
      if (invocation.verbose) emit(inspected!.verbose);
      let metadata = inspected ? inspected.tags : png ? inspectPng(bytes, resources, invocation.composite, invocation.fast === 2).tags : getPdf().inspectPdf(bytes, resources).tags;
      if (invocation.scanForXMP) metadata = scanXmp(bytes, metadata, resources);
      if (invocation.htmlDump !== undefined) emit(renderHtmlDump(bytes, file, invocation.htmlDump, resources));
      const tags = [...systemTags(file, bytes.length, metadata, invocation, resources), ...metadata];
      const rawChosen = selected(tags, invocation.tags, invocation.excludedTags, invocation.json || invocation.php ? invocation.groupFamily !== undefined : invocation.duplicates && !invocation.csv, resources, invocation.listItem, invocation.valueConvTags, invocation.struct, invocation.json ? invocation : undefined);
      sortTags(rawChosen, invocation, resources);
      const chosen = printConverted(rawChosen, invocation, resources);
      if (invocation.php || invocation.html || invocation.argFormat || invocation.xml || invocation.tab || invocation.tabular || invocation.template !== undefined) {
        const values = invocation.template !== undefined ? printConverted(selected(tags, [], invocation.excludedTags, false, resources, invocation.listItem), invocation, resources) : chosen;
        const rendered = renderPresentation(file, values, invocation, resources);
        if (typeof rendered !== "string") return undefined;
        if (invocation.php) php.push(rendered);
        else if (invocation.xml) xml.push(rendered);
        else emit(rendered);
        continue;
      }
      if (csv) {
        csv.add(file, chosen);
        continue;
      }
      const present = new Set<string>();
      if (invocation.missing) {
        for (const tag of chosen) present.add(tag.name);
      }
      const scalarOptions = {
        signal: syncSignal,
        quoteScalars: invocation.quoteScalars,
        maxDecodedBytes: resources.limits.maxDecodedBytes,
        maxOutputBytes: resources.limits.maxOutputBytes,
        maxWork: resources.limits.maxWork,
        maxRetainedBytes: resources.limits.maxRetainedBytes,
      };
      if (invocation.json) {
        const entries = ['  "SourceFile": ' + encodeJsonScalar(file, { ...scalarOptions, quoteScalars: true })];
        const tokens = new Set<string>(['"SourceFile"']);
        const primaryInstances = new Map<string, number>();
        if (invocation.groupFamily === 4) {
          for (const tag of tags) {
            primaryInstances.set(tag.name, Math.max(primaryInstances.get(tag.name) ?? 0, tag.instance));
          }
        }
        for (const [index, tag] of chosen.entries()) {
          const name = invocation.groupFamily === 1 ? tag.group + ":" + tag.name : invocation.groupFamily === 3 ? (tag.document === undefined ? "Main" : "Doc" + tag.document) + ":" + tag.name : invocation.groupFamily === 4 ? (tag.instance === primaryInstances.get(tag.name) ? "" : "Copy" + (tag.instance + 1)) + ":" + tag.name : tag.name;
          const token = encodeJsonScalar(name, { ...scalarOptions, quoteScalars: true });
          if (tokens.has(token)) continue;
          tokens.add(token);
          const value = encodeJsonTagValue(tag, invocation, resources, rawChosen[index]!.value);
          entries.push("  " + token + ": " + value);
        }
        if (invocation.missing) {
          for (const name of invocation.tags) {
            if (present.has(name) || invocation.excludedTags.has(name.toLowerCase())) continue;
            const token = encodeJsonScalar((invocation.groupFamily === 4 ? ":" : "") + name, { ...scalarOptions, quoteScalars: true });
            if (tokens.has(token)) continue;
            tokens.add(token);
            entries.push("  " + token + ': "-"');
          }
        }
        json.push("{\n" + entries.join(",\n") + "\n}");
      } else {
        if (!invocation.quiet && (invocation.files.length > 1 || invocation.progress)) emit("======== " + file + (invocation.progress ? " [" + (fileIndex + 1) + "/" + invocation.files.length + "]" : "") + "\n");
        for (const tag of chosen) {
          const value = invocation.escapeC ? escapeValue(tag.value, "c", resources) : printable(tag.value, scalarOptions);
          const group = textTagGroup(tag, invocation);
          emit(group + textTagId(tag, invocation, resources) + textTagLabel(tag.name, invocation, resources, tag.group) + value + "\n");
        }
        if (invocation.missing) {
          for (const name of invocation.tags) {
            if (!present.has(name) && !invocation.excludedTags.has(name.toLowerCase())) emit((invocation.groupFamily === 8 ? textTagGroup({ group: "" }, invocation) : "") + textTagLabel(invocation.groupFamily === 8 ? name.slice(name.lastIndexOf(":") + 1) : name, invocation, resources) + "-\n");
          }
        }
        textRead++;
      }
    }
    if (pendingWrites.length > 0) {
      if (!writeFileSync) return undefined;
      for (const pw of pendingWrites) {
        if (!pw.path || pw.path === "-" || pw.path.endsWith("/") || /(?:^|\/)\.\.(?:\/|$)/.test(pw.path)) return undefined;
      }
      for (const pw of pendingWrites) {
        if (!writeFileSync(pw.path, pw.bytes)) return undefined;
      }
    }
    if (invocation.json && !writing) emit("[" + json.join(",\n") + "]\n");
    if (invocation.php) emit("Array(" + php.join(",\n") + ");\n");
    if (invocation.xml) emit(xmlHeader + xml.join("") + "</rdf:RDF>\n");
    if (csv) emit(csv.render());
    if (!invocation.quiet && textRead && invocation.files.length > 1) emit(String(textRead).padStart(5) + " image files read\n");
    if (!invocation.quiet && (updated || unchanged)) emit(String(updated).padStart(5) + " image files updated\n");
    if (!invocation.quiet && created) emit(String(created).padStart(5) + " image files created\n");
    if (!invocation.quiet && unchanged) emit(String(unchanged).padStart(5) + " image files unchanged\n");
    return out.includes("\0") ? undefined : out;
  } catch {
    return undefined;
  } finally {
    const gc = (globalThis as { gc?: () => void }).gc;
    if (typeof gc === "function") { gc(); gc(); }
  }
}
