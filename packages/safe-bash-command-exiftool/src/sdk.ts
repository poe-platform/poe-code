import { selectorName } from "./selectors.js";
import { createCommandArguments, type CommandArguments } from "safe-bash-contracts/command";
import { parseArguments, type EchoMessage } from "./arguments.js";
import type { TagAssignment } from "./png.js";
import { metadataTagName } from "./registry.js";
import { Resources, type EngineOptions } from "./resources.js";

/** Typed options for the currently admitted CLI profile, not the full native catalog. */
export interface ExiftoolInvocationOptions {
  readonly files: readonly string[];
  /** GPX track in the VFS and explicit UTC image time (-geotag / -geotime). */
  readonly geotag?: string;
  readonly geotime?: string;
  /** Include the union of these suggested tag extensions (-Wext). */
  readonly tagExtensions?: readonly string[];
  /** Exclude these suggested tag extensions (--Wext). */
  readonly excludedTagExtensions?: readonly string[];
  /** Append failed operand names (-efile); overwrite replaces the previous list. */
  readonly errorFile?: { readonly file: string; readonly overwrite?: boolean };
  /** Read this VFS source instead of each operand; accepts filename formats such as %f.jpg (-srcfile). */
  readonly sourceFile?: string;
  /** Write text reports per input, or one named SVG with plot; refuse existing files (-w / -textOut). */
  readonly textOut?: string;
  /** Append to existing text reports (-w+). */
  readonly appendTextOut?: boolean;
  /** Replace reports (-w!); with append, truncate each destination only once. */
  readonly overwriteTextOut?: boolean;
  /** Write one text or binary file per tag (-W); %f, %t and %s select stem, tag and extension. */
  readonly tagOut?: { readonly format: string; readonly mode?: "create" | "overwrite" | "append" };
  /** Compare selected metadata with this virtual file (-diff). */
  readonly diff?: string;
  /** Additional VFS files, selected through File1:Tag / File2:Tag; accepts %f.jpg. */
  readonly file1?: string;
  readonly file2?: string;
  /** Process only these extensions, ignoring case and a leading dot (-ext). */
  readonly extensions?: readonly string[];
  /** Skip these extensions (--ext); "*" matches all and "." matches no extension. */
  readonly excludedExtensions?: readonly string[];
  /** Preserve the original filesystem modification time when writing (-P). */
  readonly preserve?: boolean;
  /** Delete explicit files’ _original backups without prompting (-delete_original!). */
  readonly deleteOriginal?: boolean;
  /** Compress written PNG text metadata (-z / -zip). */
  readonly zip?: boolean;
  /** Ordered literal messages: 1/2 before processing, 3/4 after; odd stdout, even stderr. */
  readonly echo?: readonly EchoMessage[];
  /** JPEG header extraction (-fast/-fast2); PNG stops at IDAT at level 2. Ignored when writing. */
  readonly fast?: 1 | 2;
  /** Scan supported inputs for XMP packets when ordinary extraction finds none (-scanForXMP). */
  readonly scanForXMP?: boolean;
  /** JPEG traversal before selected text tags (-v0/-v1). */
  readonly verbose?: 0 | 1;
  /** Include unregistered JPEG EXIF ASCII tags (-u). */
  readonly unknown?: boolean;
  /** Extract JPEG images referenced by the MP index (-ee). */
  readonly extractEmbedded?: boolean;
  /** List admitted extensions (-listf), or only writable ones (-listwf), without opening operands. */
  readonly listFormats?: boolean | "writable";
  /** Report explicit virtual directories themselves; currently limited to FileName (-list_dir). */
  readonly listDirectory?: boolean;
  /** List family 0/1 names (-listg/-listg1), or supported deletable groups (-listd), without opening operands. */
  readonly listGroups?: 0 | 1 | "deletable";
  /** 1 suppresses informational messages; 2 also suppresses warnings. */
  readonly quiet?: 0 | 1 | 2;
  /** Add one-based file numbers and the operand count to text headings (-progress). */
  readonly progress?: boolean;
  /** Prompt on stderr and wait for supplied stdin after processing (-pause). */
  readonly pause?: boolean;
  /** French ISO/Artist descriptions, or the default English descriptions (-lang). */
  readonly language?: "en" | "fr";
  /** Preserve the admitted XMP CreatorContactInfo object in JSON (-struct). */
  readonly struct?: boolean;
  /** JPEG HTML byte dump; true uses the TIFF header origin, a number selects the file offset. */
  readonly htmlDump?: true | number;
  /** Plot numeric tags across inputs as one SVG (-plot); textOut selects its filename. */
  readonly plot?: boolean;
  /** Windows Latin1 (cp1252) output; JSON and XML remain UTF-8. */
  readonly latin?: boolean;
  readonly filenameCharset?: "UTF8";
  readonly tags?: readonly string[];
  /** Generate composite tags by default; false extracts stored tags only (-e). */
  readonly composite?: boolean;
  readonly excludedTags?: readonly string[];
  /** Append # to a tag name to write its numeric value without print conversion. */
  readonly assignments?: readonly TagAssignment[];
  readonly format?: "text" | "json" | "php" | "csv" | "binary" | "xml" | "tab" | "tabular" | "args" | "html";
  /** CSV separator; accepts the same backslash escapes as -csvDelim. */
  readonly csvDelimiter?: string;
  readonly separator?: string;
  readonly dateFormat?: string;
  /** Supported non-executable ExifTool API settings, as NAME=VALUE strings. */
  readonly api?: readonly string[];
  /** Zero-based list item; negative indices count from the end. */
  readonly listItem?: number;
  readonly escape?: "html" | "xml" | "c";
  /** Sort tags alphabetically; false disables sorting and automatic grouping. */
  readonly sort?: boolean;
  /** Order explicit files by FileName or numeric ISO; prefix - to reverse and append # for raw values. */
  readonly fileOrder?: string;
  readonly style?: "short" | "compact" | "values";
  readonly duplicates?: boolean;
  readonly missing?: boolean;
  /** Accept -F or -F0; MakerNote offset repair is not implemented. */
  readonly fixBase?: true | 0;
  /** Use empty values for missing tags in literal print templates. */
  readonly ignoreMinorErrors?: boolean;
  /** Print text values below their descriptions; add descriptions to format listings and JSON values. */
  readonly long?: boolean;
  readonly numeric?: boolean;
  readonly tagIds?: "decimal" | "hex";
  readonly quoteScalars?: boolean;
  readonly groupFamily?: 1 | 3 | 4 | 8;
  readonly template?: string;
  /** Literal print-template parameters as NAME=VALUE; NAME alone defaults to 1. */
  readonly userParams?: readonly string[];
  /** Replace explicit virtual files with their _original backups, consuming each backup. */
  readonly restoreOriginal?: boolean;
  readonly overwrite?: "backup" | "replace" | "in-place";
  readonly destination?: string;
  readonly tagsFromFile?: string | readonly { readonly file: string; readonly tags?: readonly string[]; readonly copies?: Readonly<Record<string, string>> }[];
  /** Copy destination tag names from source tags or literal $Tag templates. */
  readonly tagCopies?: Readonly<Record<string, string>>;
  readonly importFile?: { readonly format: "json" | "csv"; readonly file: string };
}

/** Build bounded, branded argv for direct CommandDefinition SDK invocation.
 * Operands are always literal; option values never acquire flag authority.
 * Argument construction is a separate bounded operation from command execution.
 */
export function createExiftoolArguments(input: ExiftoolInvocationOptions | readonly ExiftoolInvocationOptions[], engine: EngineOptions): CommandArguments {
  const resources = new Resources(engine);
  const invocations: readonly ExiftoolInvocationOptions[] = Array.isArray(input) ? input : [input as ExiftoolInvocationOptions];
  resources.admit("retained", 256);
  const args: string[] = [];
  const append = (...parts: readonly string[]): void => {
    if (args.length >= resources.limits.maxArguments) throw new RangeError("ExifTool argument count exceeded");
    let length = 0;
    for (const part of parts) {
      if (typeof part !== "string") throw new TypeError("ExifTool option values must be strings");
      length += part.length;
    }
    resources.admit("decoded", length * 2);
    resources.admit("retained", length * 8 + 128);
    resources.admit("work", length * 4 + 32);
    args.push(parts.join(""));
  };
  for (const [index, options] of invocations.entries()) {
  if (index) append("-execute");
  const supported = ["pause", "deleteOriginal", "extractEmbedded", "restoreOriginal", "geotag", "geotime", "zip", "listDirectory", "userParams", "unknown", "struct", "plot", "scanForXMP", "tagExtensions", "excludedTagExtensions", "errorFile", "appendTextOut", "overwriteTextOut", "progress", "diff", "verbose", "sourceFile", "htmlDump", "language", "tagCopies", "importFile", "separator", "dateFormat", "api", "extensions", "excludedExtensions", "preserve", "echo", "fast", "fileOrder", "listFormats", "listGroups", "sort", "quiet", "composite", "listItem", "latin", "long", "escape", "csvDelimiter", "files", "tags", "excludedTags", "assignments", "format", "style", "duplicates", "missing", "fixBase", "ignoreMinorErrors", "numeric", "tagIds", "quoteScalars", "groupFamily", "overwrite", "destination", "template", "filenameCharset", "tagsFromFile", "textOut", "tagOut", "file1", "file2"];
  resources.admit("retained", 256);
  for (const key in options) {
    if (!Object.hasOwn(options, key)) continue;
    resources.admit("work", key.length * 2 + supported.length);
    resources.admit("retained", key.length * 2 + 32);
    if (!supported.includes(key)) throw new TypeError("Unsupported ExifTool SDK option: " + key);
  }
  const count = options.files.length + ((options.extensions?.length ?? 0) + (options.excludedExtensions?.length ?? 0)) * 2 + (options.tags?.length ?? 0) + (options.excludedTags?.length ?? 0) * 2 + (options.assignments?.length ?? 0);
  if (!Number.isSafeInteger(count) || count > resources.limits.maxArguments) throw new RangeError("ExifTool argument count exceeded");
  const userParams = new Map<string, string>();
  for (const parameter of options.userParams ?? []) {
    append("-userParam"); append(parameter);
    const equals = parameter.indexOf("=");
    userParams.set((equals < 0 ? parameter : parameter.slice(0, equals)).toLowerCase(), "");
  }
  const tagName = (name: string, assignment: boolean): void => {
    if (typeof name !== "string") throw new TypeError("ExifTool tag names must be strings");
    resources.admit("work", name.length * 4 + 32);
    resources.admit("retained", name.length * 4 + 64);
    const selector = name.endsWith("#") ? name.slice(0, -1) : name;
    if (!(assignment ? metadataTagName(selector) : selectorName(selector, userParams)) && selector !== "MissingTag" && !(assignment && selector === "all")) {
      throw new Error("ExifTool option/tag not yet supported: " + name);
    }
  };
  if (options.errorFile !== undefined) {
    append(options.errorFile.overwrite ? "-efile!" : "-efile");
    append(options.errorFile.file);
  }
  for (const extension of options.tagExtensions ?? []) { append("-Wext"); append(extension); }
  for (const extension of options.excludedTagExtensions ?? []) { append("--Wext"); append(extension); }
  if (options.deleteOriginal) append("-delete_original!");
  if (options.diff !== undefined) { append("-diff"); append(options.diff); }
  if (options.geotag !== undefined) { append("-geotag"); append(options.geotag); }
  if (options.geotime !== undefined) append("-geotime=", options.geotime);
  if (options.struct) append("-struct");
  if (options.plot) append("-plot");
  if (options.scanForXMP) append("-scanForXMP");
  if (options.extractEmbedded) append("-ee");
  if (options.unknown) append("-u");
  if (options.verbose !== undefined) {
    if (options.verbose !== 0 && options.verbose !== 1) throw new TypeError("Unsupported ExifTool verbose level");
    append("-v", String(options.verbose));
  }
  if (options.fast !== undefined) {
    if (options.fast !== 1 && options.fast !== 2) throw new TypeError("Unsupported ExifTool fast level");
    append(options.fast === 1 ? "-fast" : "-fast2");
  }
  if (options.sourceFile !== undefined) { append("-srcfile"); append(options.sourceFile); }
  if ((options.appendTextOut || options.overwriteTextOut) && options.textOut === undefined) throw new TypeError("Text report modes require textOut");
  if (options.textOut !== undefined) { append("-w", options.appendTextOut ? "+" : "", options.overwriteTextOut ? "!" : ""); append(options.textOut); }
  if (options.tagOut !== undefined) {
    const mode = options.tagOut.mode ?? "create";
    if (mode !== "create" && mode !== "overwrite" && mode !== "append") throw new TypeError("Unsupported ExifTool tag output mode");
    append(mode === "overwrite" ? "-W!" : mode === "append" ? "-W+" : "-W");
    append(options.tagOut.format);
  }
  if (options.file1 !== undefined) { append("-file1"); append(options.file1); }
  if (options.file2 !== undefined) { append("-file2"); append(options.file2); }
  for (const message of options.echo ?? []) {
    if (message.number !== 1 && message.number !== 2 && message.number !== 3 && message.number !== 4) throw new TypeError("Unsupported ExifTool echo number");
    append("-echo", String(message.number)); append(message.text);
  }
  if (options.quiet !== undefined) {
    if (options.quiet !== 0 && options.quiet !== 1 && options.quiet !== 2) throw new TypeError("Unsupported ExifTool quiet level");
    for (let level = 0; level < options.quiet; level++) append("-q");
  }
  if (options.filenameCharset !== undefined) { append("-charset"); append("filename=", options.filenameCharset); }
  if (options.language !== undefined) { append("-lang"); append(options.language); }
  if (options.htmlDump !== undefined) {
    if (options.htmlDump !== true && (!Number.isSafeInteger(options.htmlDump) || options.htmlDump < 0)) throw new TypeError("Invalid HTML dump offset");
    append("-htmlDump", options.htmlDump === true ? "" : String(options.htmlDump));
  }
  if (options.format !== undefined && options.format !== "text") {
    const flag = { html: "-h", args: "-args", json: "-j", php: "-php", csv: "-csv", binary: "-b", xml: "-X", tab: "-t", tabular: "-T" }[options.format];
    if (!flag) throw new TypeError("Unsupported ExifTool output format");
    append(flag);
  }
  if (options.escape !== undefined) {
    const flag = { html: "-E", xml: "-ex", c: "-ec" }[options.escape];
    if (!flag) throw new TypeError("Unsupported ExifTool escaping");
    append(flag);
  }
  if (options.style !== undefined) {
    const flag = { short: "-s", compact: "-S", values: "-s3" }[options.style];
    if (!flag) throw new TypeError("Unsupported ExifTool output style");
    append(flag);
  }
  if (options.fileOrder !== undefined) { append("-fileOrder"); append(options.fileOrder); }
  if (options.sort !== undefined) {
    if (typeof options.sort !== "boolean") throw new TypeError("Invalid ExifTool sort option");
    append(options.sort ? "-sort" : "--sort");
  }
  if (options.listItem !== undefined) {
    if (!Number.isSafeInteger(options.listItem)) throw new TypeError("Invalid list item index");
    append("-listItem"); append(String(options.listItem));
  }
  if (options.separator !== undefined) { append("-sep"); append(options.separator); }
  if (options.dateFormat !== undefined) { append("-d"); append(options.dateFormat); }
  for (const setting of options.api ?? []) { append("-api"); append(setting); }
  if (options.csvDelimiter !== undefined) { append("-csvDelim"); append(options.csvDelimiter); }
  if (options.preserve) append("-P");
  if (options.zip) append("-z");
  if (options.template !== undefined) { append("-p"); append(options.template); }
  if (options.duplicates) append("-a");
  if (options.missing) append("-f");
  if (options.fixBase !== undefined) {
    if (options.fixBase !== true && options.fixBase !== 0) throw new TypeError("Unsupported ExifTool base repair value");
    append(options.fixBase === true ? "-F" : "-F0");
  }
  if (options.ignoreMinorErrors) append("-m");
  if (options.tagIds !== undefined) {
    if (options.tagIds !== "decimal" && options.tagIds !== "hex") throw new TypeError("Unsupported ExifTool tag ID format");
    append(options.tagIds === "decimal" ? "-D" : "-H");
  }
  if (options.listGroups !== undefined) {
    if (options.listGroups !== 0 && options.listGroups !== 1 && options.listGroups !== "deletable") throw new TypeError("Unsupported ExifTool group family");
    append(options.listGroups === "deletable" ? "-listd" : "-listg" + options.listGroups);
  }
  if (options.listFormats) append(options.listFormats === "writable" ? "-listwf" : "-listf");
  if (options.listDirectory) append("-list_dir");
  if (options.latin) append("-L");
  if (options.pause) append("-pause");
  if (options.progress) append("-progress");
  if (options.long) append("-l");
  if (options.composite === false) append("-e");
  if (options.numeric) append("-n");
  if (options.quoteScalars) { append("-api"); append("StructFormat=JSONQ"); }
  if (options.groupFamily !== undefined) {
    if (options.groupFamily !== 4 && options.groupFamily !== 3 && options.groupFamily !== 1 && options.groupFamily !== 8) throw new TypeError("Unsupported ExifTool group family");
    append("-G", String(options.groupFamily));
  }
  if (options.restoreOriginal) append("-restore_original");
  if (options.overwrite !== undefined && options.overwrite !== "backup") {
    const flag = { replace: "-overwrite_original", "in-place": "-overwrite_original_in_place" }[options.overwrite];
    if (!flag) throw new TypeError("Unsupported ExifTool overwrite policy");
    append(flag);
  }
  if (options.destination !== undefined) { append("-o"); append(options.destination); }
  if (options.importFile !== undefined) {
    if (options.importFile.format !== "json" && options.importFile.format !== "csv") throw new TypeError("Unsupported ExifTool import format");
    append("-", options.importFile.format, "=", options.importFile.file);
  }
  if (options.tagsFromFile !== undefined) {
    if (typeof options.tagsFromFile === "string") { append("-tagsFromFile"); append(options.tagsFromFile); }
    else for (const source of options.tagsFromFile) {
      append("-tagsFromFile"); append(source.file);
      for (const tag of source.tags ?? []) { tagName(tag, false); append("-", tag); }
      for (const [name, value] of Object.entries(source.copies ?? {})) { tagName(name, true); append("-", name, "<", value); }
    }
  }
  for (const [name, value] of Object.entries(options.tagCopies ?? {})) { tagName(name, true); append("-", name, "<", value); }
  for (const tag of options.tags ?? []) { tagName(tag, false); append("-", tag); }
  for (const tag of options.excludedTags ?? []) { tagName(tag, false); append("-x"); append(tag); }
  for (const assignment of options.assignments ?? []) {
    tagName(assignment.name, true);
    const suffix = { set: "=", remove: "-=", add: "+=" }[assignment.operation];
    if (!suffix) throw new TypeError("Unsupported ExifTool assignment operation");
    append("-", assignment.name, assignment.numeric && !assignment.name.endsWith("#") ? "#" : "", suffix, assignment.value);
  }
  for (const extension of options.extensions ?? []) { append("-ext"); append(extension); }
  for (const extension of options.excludedExtensions ?? []) { append("--ext"); append(extension); }
  if (invocations.length === 1) append("--");
  for (const file of options.files) {
    // A batch cannot use -- before a boundary; qualify option-looking filenames.
    if (invocations.length > 1 && file.startsWith("-") && file !== "-") append("./", file);
    else append(file);
  }
  }
  // Keep unsupported combination and stdin policy identical to CLI admission.
  resources.admit("retained", args.length * 128);
  resources.admit("work", resources.usage.decoded * 4 + args.length * 64);
  let nextArgument = 0, files = 0;
  do {
    const invocation = parseArguments(args, { ...resources.limits, maxFiles: resources.limits.maxFiles - files }, [], nextArgument);
    nextArgument = invocation.nextArgument ?? args.length;
    files += invocation.files.length * (invocation.alternateFiles.length + 1) + Number(invocation.diff !== undefined) + Number(invocation.geotag !== undefined);
  } while (nextArgument < args.length);
  return createCommandArguments(args, {
    assertOpen() { engine.signal.throwIfAborted(); },
    reserve(bytes, slots) {
      resources.admit("retained", bytes + slots * 16);
      // Admission counts cumulative allocations, rather than live heap usage.
      return { commit() {}, release() {} };
    },
  });
}
