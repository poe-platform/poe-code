import { selectorName } from "./selectors.js";
import { validateDateFormat } from "./date-format.js";
import { metadataTagName } from "./registry.js";
import type { TagAssignment } from "./png.js";
import type { ResourceLimits } from "./resources.js";
export interface EchoMessage { readonly number: 1 | 2 | 3 | 4; readonly text: string }
export interface MetadataSource {
  readonly format: "copy" | "json" | "csv";
  readonly file: string;
  readonly tags: string[];
  readonly mappings: { name: string; template: string }[];
  after: number;
}
export interface Invocation {
  nextArgument?: number;
  readonly echo: EchoMessage[];
  readonly userParams: Map<string, string>;
  readonly userParamTags: Map<string, string>;
  readonly tagExtensionFilters: { extension: string; include: boolean }[];
  readonly extensionFilters: { extension: string; include: boolean }[];
  readonly files: string[]; readonly tags: string[]; readonly assignments: (TagAssignment & { readonly numeric?: boolean })[];
  errorFile?: { file: string; overwrite: boolean };
  geotag?: string;
  geotime?: string;
  separator?: string;
  sourceFile?: string;
  textOut?: string;
  appendTextOut?: boolean;
  overwriteTextOut?: boolean;
  tagOut?: { readonly format: string; readonly mode: "create" | "overwrite" | "append" };
  readonly alternateFiles: { group: "File1" | "File2"; file: string }[];
  listJoin?: string;
  dateFormat?: string;
  language?: "en" | "fr";
  struct?: boolean;
  htmlDump?: true | number;
  plot?: boolean;
  diff?: string;
  restoreOriginal?: boolean;
  deleteOriginal?: boolean;
  preserve?: boolean;
  zip?: boolean;
  fast?: 1 | 2;
  scanForXMP?: boolean;
  verbose?: 0 | 1;
  unknown?: boolean;
  extractEmbedded?: boolean;
  quiet: number;
  ignoreMinorErrors?: boolean;
  progress?: boolean;
  pause?: boolean;
  listFormats?: true | "writable";
  listGroups?: 0 | 1 | "deletable";
  listDirectory?: boolean;
  listItem?: number;
  composite: boolean;
  tagIds?: "decimal" | "hex";
  sort?: boolean;
  fileOrder?: "FileName" | "-FileName" | "ISO" | "-ISO";
  numeric: boolean; readonly valueConvTags: number[]; readonly excludedTags: Set<string>;
  latin: boolean; long: boolean; json: boolean; csv: boolean; csvDelimiter: string; quoteScalars: boolean; duplicates: boolean; binary: boolean; missing: boolean;
  style: "description" | "long" | "short" | "compact" | "values"; overwrite: "backup" | "replace" | "in-place";
  escape: "html" | "xml" | undefined; escapeC: boolean;
  destination: string | undefined;
  readonly sources: MetadataSource[];
  groupFamily: 1 | 3 | 4 | 8 | undefined;
  argFormat: boolean; html: boolean; php: boolean; xml: boolean; tab: boolean; tabular: boolean; template: string | undefined;
}
export function parseArguments(args: readonly string[], limits: ResourceLimits, echo: EchoMessage[] = [], start = 0): Invocation {
  if (args.length > (limits.maxArguments ?? Infinity)) throw new RangeError("ExifTool argument count exceeded");
  let extent = 0;
  if (!start) for (const arg of args) { extent += arg.length * 2; if (extent > limits.maxDecodedBytes) throw new RangeError("ExifTool argument decoded budget exceeded"); }
  const result: Invocation = { echo, userParams: new Map(), userParamTags: new Map(), tagExtensionFilters: [], alternateFiles: [], extensionFilters: [], quiet: 0, files: [], tags: [], assignments: [], composite: true, numeric: false, valueConvTags: [], excludedTags: new Set(), latin: false, long: false, json: false, csv: false, csvDelimiter: ",", quoteScalars: false, duplicates: false,
    binary: false, missing: false, escape: undefined, escapeC: false, style: "description", overwrite: "backup", destination: undefined, sources: [], groupFamily: undefined, argFormat: false, html: false, php: false, xml: false, tab: false, tabular: false, template: undefined };
  let shortLevel = 0;
  let literal = false;
  let valueConvSelector = false;
  for (let index = start; index < args.length; index++) {
    const arg = args[index]!;
    const option = arg.toLowerCase();
    const value = (): string => { if (++index >= args.length) throw new Error("Missing argument for " + arg); return args[index]!; };
    if (literal || !arg.startsWith("-") || arg === "-") { result.files.push(arg); continue; }
    if (arg === "--") { literal = true; continue; }
    if (option.startsWith("-execute") && [...option.slice(8)].every(character => character >= "0" && character <= "9")) {
      result.nextArgument = index + 1;
      break;
    }
    if (option === "-geotag" || option.startsWith("-geotag=")) {
      if (result.geotag !== undefined) throw new Error("Repeated -geotag options are not yet supported");
      result.geotag = option === "-geotag" ? value() : arg.slice(8);
      if (!result.geotag || result.geotag === "-") throw new Error("Geotag requires an explicit GPX file");
      continue;
    }
    if (option.startsWith("-geotime=")) { result.geotime = arg.slice(9); continue; }
    if (option === "-plot") { result.plot = true; continue; }
    if (["-W", "-W!", "-W+"].includes(arg) || ["-tagout", "-tagout!", "-tagout+"].includes(option)) {
      if (result.tagOut !== undefined) throw new Error("Repeated -W options are not yet supported");
      const format = value();
      if (!format || format === "-") throw new Error("-W requires a VFS filename format");
      result.tagOut = { format, mode: arg.endsWith("!") ? "overwrite" : arg.endsWith("+") ? "append" : "create" };
      continue;
    }
    if (["-w", "-w+", "-w!", "-w+!", "-w!+"].includes(arg) || ["-textout", "-textout+", "-textout!", "-textout+!", "-textout!+"].includes(option)) {
      if (result.textOut !== undefined) throw new Error("Repeated -w options are not yet supported");
      result.textOut = value();
      result.appendTextOut = arg.includes("+");
      result.overwriteTextOut = arg.includes("!");
      if (!result.textOut || result.textOut === "-") throw new Error("-w requires an extension or VFS filename format");
      continue;
    }
    if (option === "-file1" || option === "-file2") {
      const group = option === "-file1" ? "File1" : "File2";
      const file = value();
      if (!file || file === "-") throw new Error(arg + " requires an explicit VFS file");
      if (result.alternateFiles.some(source => source.group === group)) throw new Error("Repeated " + arg + " options are not yet supported");
      result.alternateFiles.push({ group, file });
      continue;
    }
    if (option === "-srcfile") {
      if (result.sourceFile !== undefined) throw new Error("Repeated -srcfile options are not yet supported");
      result.sourceFile = value();
      if (!result.sourceFile || result.sourceFile === "-") throw new Error("-srcfile requires an explicit VFS file");
      continue;
    }
    if (option === "-wext" || option === "--wext") {
      const extension = value();
      result.tagExtensionFilters.push({ extension: (extension.startsWith(".") ? extension.slice(1) : extension).toLowerCase(), include: option === "-wext" });
      continue;
    }
    if (["-ext", "-extension", "--ext", "--extension"].includes(option)) {
      result.extensionFilters.push({ extension: value(), include: !option.startsWith("--") });
      continue;
    }
    if (["-echo", "-echo1", "-echo2", "-echo3", "-echo4"].includes(option)) {
      echo.push({ number: option === "-echo2" ? 2 : option === "-echo3" ? 3 : option === "-echo4" ? 4 : 1, text: value() });
      continue;
    }
    if (["-v0", "-verbose0", "-v", "-v1", "-verbose", "-verbose1"].includes(option)) {
      result.verbose = option.endsWith("0") ? 0 : 1;
      continue;
    }
    if (["-efile", "-efile1", "-efile!", "-efile1!"].includes(option)) {
      result.errorFile = { file: value(), overwrite: option.endsWith("!") };
      continue;
    }
    if (option === "-restore_original") { result.restoreOriginal = true; continue; }
    if (option === "-diff") { result.diff = value(); continue; }
    if (option === "-ee" || option === "-extractembedded") { result.extractEmbedded = true; result.duplicates = true; continue; }
    if (option === "-u" || option === "-unknown") { result.unknown = true; continue; }
    if (option === "-k" || option === "-pause") { result.pause = true; continue; }
    if (option === "-progress") { result.progress = true; continue; }
    if (option === "-scanforxmp") { result.scanForXMP = true; continue; }
    if (option === "-fast" || option === "-fast2") { result.fast = option === "-fast" ? 1 : 2; continue; }
    if (option === "-listd") { result.listGroups = "deletable"; continue; }
    if (option === "-listg" || option === "-listg0" || option === "-listg1") { result.listGroups = option === "-listg1" ? 1 : 0; continue; }
    if (option === "-delete_original!") { result.deleteOriginal = true; continue; }
    if (option === "-list_dir") { result.listDirectory = true; continue; }
    if (option === "-listf") { result.listFormats = true; continue; }
    if (option === "-listwf") { result.listFormats = "writable"; continue; }
    if (option === "-q" || option === "-quiet") { result.quiet++; continue; }
    if (option === "-lang") {
      const language = value();
      if (language !== "en" && language !== "fr") throw new Error("ExifTool language not yet supported: " + language);
      result.language = language;
      continue;
    }
    if (option === "-config") { if (value() !== "") throw new Error("User configuration modules are not supported"); continue; }
    if (arg === "-L" || option === "-latin") { result.latin = true; continue; }
    if (option === "-charset") {
      const charset = value().toLowerCase();
      if (charset === "latin" || charset === "utf8") result.latin = charset === "latin";
      else if (charset !== "filename=utf8") throw new Error("Only Latin/UTF8 output and UTF-8 filename charsets are currently supported");
      continue;
    }
    if (arg === "-D" || option === "-decimal") { result.tagIds = "decimal"; continue; }
    if (arg === "-H" || option === "-hex") { result.tagIds = "hex"; continue; }
    if (arg === "-e" || option === "--composite") { result.composite = false; continue; }
    if (arg === "-E" || option === "-escapehtml") { result.escape = "html"; continue; }
    if (option === "-ex" || option === "-escapexml") { result.escape ??= "xml"; continue; }
    if (option === "-ec" || option === "-escapec") { result.escapeC = true; continue; }
    if (option === "-l" || option === "-long") { result.long = true; continue; }
    if (option.startsWith("-json=") || option.startsWith("-j=") || option.startsWith("-csv=")) {
      const file = arg.slice(arg.indexOf("=") + 1);
      if (!file || file === "-") throw new Error("Metadata imports require an explicit VFS file");
      result.sources.push({ format: option.startsWith("-csv=") ? "csv" : "json", file, tags: [], mappings: [], after: result.assignments.length });
      continue;
    }
    if (option === "-j" || option === "-json") { result.json = true; continue; }
    if (option === "-struct") { result.struct = true; continue; }
    if (option === "-php") { result.php = true; continue; }
    if (option === "-fileorder") {
      const key = value().toLowerCase();
      const name = key.endsWith("#") ? key.slice(0, -1) : key;
      if (!["filename", "-filename", "iso", "-iso"].includes(name)) throw new Error("ExifTool file order tag not yet supported: " + key);
      // Repeated identical keys cannot break ties; the first direction wins.
      result.fileOrder ??= name === "filename" ? "FileName" : name === "-filename" ? "-FileName" : name === "iso" ? "ISO" : "-ISO";
      continue;
    }
    if (option === "-sort" || option === "--sort") { result.sort = option === "-sort"; continue; }
    if (option === "-args" || option === "-argformat") { result.argFormat = true; continue; }
    if (option === "-listitem") {
      const input = value();
      let digit = input[0] === "-" || input[0] === "+" ? 1 : 0;
      if (digit === input.length) throw new Error("Invalid list item index: " + input);
      for (; digit < input.length; digit++) if (input[digit]! < "0" || input[digit]! > "9") throw new Error("Invalid list item index: " + input);
      result.listItem = Number(input);
      if (!Number.isSafeInteger(result.listItem)) throw new Error("Invalid list item index: " + input);
      continue;
    }
    if (arg === "-d" || option === "-dateformat") { result.dateFormat = value(); validateDateFormat(result.dateFormat); continue; }
    if (option === "-sep" || option === "-separator") { result.separator = value(); continue; }
    if (option === "-csv") { result.csv = true; continue; }
    if (option === "-csvdelim") {
      result.csvDelimiter = value();
      if (result.csvDelimiter.includes('"')) throw new Error("CSV delimiter must not contain a double quote");
      continue;
    }
    if (option.startsWith("-htmldump")) {
      const offset = option.slice(9);
      for (const digit of offset) if (digit < "0" || digit > "9") throw new Error("Invalid HTML dump offset: " + offset);
      if (offset && !Number.isSafeInteger(Number(offset))) throw new Error("Invalid HTML dump offset: " + offset);
      result.htmlDump = offset ? Number(offset) : true;
      result.html = true;
      continue;
    }
    if (arg === "-h" || option === "-htmlformat") { result.html = true; continue; }
    if (arg === "-G3") { result.groupFamily = 3; continue; }
    if (arg === "-G1") { result.groupFamily = 1; continue; }
    if (arg === "-G8") { result.groupFamily = 8; continue; }
    if (arg === "-X" || option === "-xmlformat") { result.xml = true; result.duplicates = true; continue; }
    if (arg === "-x" || option === "-exclude") {
      const name = value();
      if (!name || name.startsWith("-")) throw new Error("Invalid exclusion for " + arg);
      const known = selectorName(name);
      result.excludedTags.add((known ?? name).toLowerCase());
      continue;
    }
    if (arg === "-T" || option === "-table") { result.tabular = true; result.missing = true; continue; }
    if (arg === "-P" || option === "-preserve") { result.preserve = true; continue; }
    if (option === "-z" || option === "-zip") { result.zip = true; continue; }
    if (arg === "-p" || option === "-printformat") { result.template = value(); continue; }
    if (arg === "-G4") { result.groupFamily = 4; continue; }
    if (option === "-userparam") {
      const setting = value(), equals = setting.indexOf("=");
      const name = (equals < 0 ? setting : setting.slice(0, equals)).toLowerCase();
      if (!name) throw new Error("User parameter requires a name");
      const content = equals < 0 ? "1" : setting.slice(equals + 1);
      result.userParams.set(name, content);
      if (name.endsWith("#")) {
        const tag = setting.slice(0, (equals < 0 ? setting.length : equals) - 1);
        if (!tag) throw new Error("Invalid user parameter tag name");
        for (const char of tag) if (!(char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9" || char === "_")) throw new Error("Invalid user parameter tag name");
        result.userParamTags.set(name.slice(0, -1), tag);
      }
      continue;
    }
    if (option === "-api") {
      const setting = value(), equals = setting.indexOf("=");
      const key = (equals < 0 ? setting : setting.slice(0, equals)).toLowerCase();
      const content = equals < 0 ? "1" : setting.slice(equals + 1);
      if (key === "dateformat") { validateDateFormat(content); result.dateFormat = content; }
      else if (key === "listjoin") result.listJoin = content;
      else if (key === "structformat" && ["json", "jsonq"].includes(content.toLowerCase())) result.quoteScalars = content.toLowerCase() === "jsonq";
      else if (["printconv", "duplicates", "composite"].includes(key) && ["0", "1"].includes(content)) {
        if (key === "printconv") result.numeric = content === "0";
        else if (key === "duplicates") result.duplicates = content === "1";
        else result.composite = content === "1";
      } else throw new Error("API option not yet supported: " + setting);
      continue;
    }
    if (arg === "-t" || option === "-tab") { result.tab = true; continue; }
    if (option === "-a" || option === "-duplicates") { result.duplicates = true; continue; }
    if (option === "--duplicates") { result.duplicates = false; continue; }
    if (option === "-b" || option === "-binary") { result.binary = true; continue; }
    // MakerNote base repair has no effect on the currently extracted tags.
    if (arg === "-F" || arg === "-F0" || option === "-fixbase") continue;
    if (arg === "-f" || option === "-forceprint") { result.missing = true; continue; }
    if (option === "-m" || option === "-ignoreminorerrors") { result.ignoreMinorErrors = true; continue; }
    if (["-s", "-ss", "-sss", "-s1", "-s2", "-s3", "-short", "-veryshort"].includes(option)) {
      shortLevel = arg === "-S" || option === "-s2" || option === "-veryshort" ? 2 : option === "-s1" ? 1 : option === "-s3" ? 3 : Math.min(3, shortLevel + (option === "-short" ? 1 : arg.length - 1));
      result.style = shortLevel >= 3 ? "values" : shortLevel === 2 ? "compact" : "short";
      continue;
    }
    if (option === "-n" || option === "--printconv") { result.numeric = true; continue; }
    if (option === "-overwrite_original") { result.overwrite = "replace"; continue; }
    if (option === "-overwrite_original_in_place") { result.overwrite = "in-place"; continue; }
    if (option === "-tagsfromfile") {
      const file = value();
      if (file === "-") throw new Error("tagsFromFile stdin is not supported");
      result.sources.push({ format: "copy", file, tags: [], mappings: [], after: result.assignments.length });
      continue;
    }
    if (option === "-o" || option === "-out") { result.destination = value(); continue; }
    if (["-if", "-stay_open", "-@", "-common_args"].includes(option) || option.startsWith("-execute")) throw new Error("ExifTool option not yet supported (no code evaluation or ambient polling): " + arg);
    const redirect = arg.indexOf("<");
    if (redirect > 1 && arg.indexOf("=") < 0) {
      const name = metadataTagName(arg.slice(1, redirect));
      const expression = arg.slice(redirect + 1);
      if (!name || !expression) throw new Error("Invalid tag copy expression");
      const template = expression.includes("$") ? expression : "${" + expression + "}";
      for (const part of parseTemplate(template)) void part;
      let source = result.sources.at(-1);
      if (!source) { source = { format: "copy", file: "@", tags: [], mappings: [], after: result.assignments.length }; result.sources.push(source); }
      if (source.format !== "copy") throw new Error("Tag copy expressions require tagsFromFile");
      source.mappings.push({ name, template });
      continue;
    }
    const equals = arg.indexOf("=");
    let name = arg.slice(1, equals < 0 ? undefined : equals);
    const operation = name.endsWith("+") ? "add" : name.endsWith("-") ? "remove" : "set";
    if (operation !== "set") name = name.slice(0, -1);
    const numeric = name.endsWith("#");
    if (numeric) { if (equals < 0) { valueConvSelector = true; result.valueConvTags.push(result.tags.length); } name = name.slice(0, -1); }
    const known = metadataTagName(name);
    if (equals >= 0) result.assignments.push({ name: known ?? name, operation, value: arg.slice(equals + 1), ...(numeric ? { numeric: true } : {}) });
    else if (selectorName(name)) (result.sources.at(-1)?.tags ?? result.tags).push(selectorName(name)!);
    else result.tags.push(name);
  }
  for (const name of result.tags) {
    if (!selectorName(name, result.userParams)) throw new Error("ExifTool option/tag not yet supported: -" + name);
  }
  for (const name of result.excludedTags) {
    if (!selectorName(name, result.userParams)) throw new Error("ExifTool exclusion tag not yet supported: " + name);
  }
  const listing = result.listFormats || result.listGroups !== undefined;
  if ((result.geotag !== undefined) !== (result.geotime !== undefined)) throw new Error("Geotag requires a GPX file and explicit -geotime");
  if (result.geotag !== undefined && result.files.length + 1 > (limits.maxFiles ?? Infinity)) throw new RangeError("ExifTool file count exceeded");
  const writing = result.geotag !== undefined || result.assignments.length > 0 || result.sources.length > 0 || result.destination !== undefined;
  if (result.restoreOriginal && (writing || result.files.includes("-"))) throw new Error("Restore original requires explicit files without metadata writes");
  if (result.deleteOriginal && (result.restoreOriginal || writing || result.files.includes("-") || result.listFormats || result.listDirectory || result.textOut !== undefined || result.tagOut !== undefined || result.errorFile !== undefined || result.diff !== undefined)) throw new Error("Delete original requires explicit files without metadata writes or reports");
  if (result.listDirectory && (writing || !result.tags.length || result.tags.some(name => name.toLowerCase() !== "filename") || result.files.includes("-") || listing || result.sourceFile !== undefined || result.alternateFiles.length || result.scanForXMP || result.htmlDump !== undefined || result.plot || result.diff !== undefined || result.verbose !== undefined || result.template !== undefined || result.textOut !== undefined || result.tagOut !== undefined || result.errorFile !== undefined || result.fileOrder === "ISO" || result.fileOrder === "-ISO")) {
    throw new Error("-list_dir requires FileName extraction from explicit VFS operands");
  }

  if (result.struct && (!result.json || writing)) throw new Error("Structured metadata currently requires JSON extraction");
  if (result.plot && (writing || result.appendTextOut || result.overwriteTextOut || result.tagOut || result.diff !== undefined || listing || result.htmlDump !== undefined || result.verbose !== undefined || result.json || result.php || result.csv || result.binary || result.xml || result.html || result.argFormat || result.tab || result.tabular || result.template !== undefined)) throw new Error("Plot requires numeric metadata extraction");
  if (result.tagOut !== undefined && (writing || result.textOut !== undefined || result.diff !== undefined || result.json || result.php || result.csv || result.xml || result.html || result.argFormat || result.tab || result.tabular || result.template !== undefined || listing || result.htmlDump !== undefined || result.verbose !== undefined || result.files.includes("-"))) throw new Error("-W currently requires text or binary extraction from explicit files");
  if (result.textOut !== undefined && (writing || result.diff !== undefined || result.json || result.php || result.csv || result.binary || result.xml || result.html || result.argFormat || result.tab || result.tabular || result.template !== undefined || listing || result.files.includes("-"))) throw new Error("-w currently requires plain text extraction from explicit files");
  if (result.diff !== undefined) {
    if (writing || listing || result.htmlDump !== undefined || result.verbose !== undefined || result.json || result.csv || result.binary || result.xml || result.html || result.argFormat || result.tab || result.tabular || result.template !== undefined || result.long || result.tagIds !== undefined || result.groupFamily === 4) throw new Error("Diff requires plain text extraction");
    if (result.diff === "-") throw new Error("Diff requires an explicit comparison file");
    if (result.files.length + 1 > (limits.maxFiles ?? Infinity)) throw new RangeError("ExifTool file count exceeded");
    result.duplicates = true;
  }
  if ((result.alternateFiles.length || result.groupFamily === 8) && (writing || result.json || result.php || result.csv || result.binary || result.xml || result.html || result.argFormat || result.tab || result.tabular || result.template !== undefined || result.verbose)) throw new Error("Alternate files and -G8 currently require plain text extraction");
  if (result.verbose && (writing || result.json || result.csv || result.binary || result.xml || result.html || result.argFormat || result.tab || result.tabular || result.template !== undefined)) throw new Error("Verbose output currently requires JPEG text extraction");
  if (result.sourceFile !== undefined && writing) throw new Error("-srcfile currently requires extraction");
  if (listing && writing) throw new Error("Listing formats or groups cannot be combined with metadata writes");
  if (!result.files.length && !listing) throw new Error("No file specified");
  if (result.fileOrder && result.files.includes("-")) throw new Error("ExifTool file ordering requires explicit files");
  if (result.files.filter(file => file === "-").length > 1) throw new Error("Repeated stdin operands are not supported");
  if (result.files.length * (result.alternateFiles.length + 1) > (limits.maxFiles ?? Infinity)) throw new RangeError("ExifTool file count exceeded");
  if (result.long && !listing && (writing || result.csv || result.binary || result.html || result.argFormat || result.xml || result.tab || result.tabular || result.template !== undefined)) throw new Error("Long output requires plain text or JSON extraction");
  if (result.long && shortLevel < 2) result.style = shortLevel ? "description" : "long";
  if (result.json && result.binary) throw new Error("JSON binary policy not yet supported");
  if (result.csv && (result.json || result.binary || writing)) throw new Error("CSV combined output/import policy not yet supported");
  if (result.csv && valueConvSelector) throw new Error("CSV ValueConv-qualified headers not yet supported");
  if (result.groupFamily === 3 && (writing || result.csv || result.binary || result.xml || result.html || result.php || result.tab || result.tabular || result.argFormat || result.template !== undefined)) throw new Error("-G3 requires plain text or JSON extraction");
  if (result.groupFamily === 4 && (!result.json || writing)) throw new Error("Group-family qualification outside JSON not yet supported");
  if (result.groupFamily === 1 && (result.csv || result.binary || result.xml || result.tabular || result.template !== undefined || writing)) throw new Error("-G1 requires text extraction in this profile");
  if ([result.html, result.argFormat, result.json, result.php, result.csv, result.binary, result.xml, result.tab || result.tabular, result.template !== undefined].filter(Boolean).length > 1) throw new Error("Conflicting ExifTool output modes");
  if ((result.html || result.argFormat || result.php || result.xml || result.tab || result.tabular || result.template !== undefined) && writing) throw new Error("Presentation modes require extraction");
  if (result.template !== undefined) {
    const parts = parseTemplate(result.template, result.userParams);
    while (!parts.next().done) { /* Validate the entire template before acquiring files. */ }
  }
  return result;
}

/** Only literal text and admitted $Tag substitutions; never template files or expressions. */
export function* parseTemplate(template: string, userParams?: ReadonlyMap<string, string>): Generator<{ literal?: string; tag?: string }> {
  let start = 0;
  for (let index = 0; index < template.length; index++) {
    if (template[index] !== "$") continue;
    if (index > start) yield { literal: template.slice(start, index) };
    const braced = template[index + 1] === "{";
    if (braced) index++;
    const begin = ++index;
    while (index < template.length && ((template[index]! >= "A" && template[index]! <= "Z") || (template[index]! >= "a" && template[index]! <= "z") || (template[index]! >= "0" && template[index]! <= "9") || template[index] === "_" || braced && ":-".includes(template[index]!))) index++;
    const name = template.slice(begin, index);
    const parameter = userParams?.get(name.toLowerCase());
    const tag = selectorName(name);
    if ((!tag && parameter === undefined) || name.includes("*") || name.includes("?") || name.toLowerCase() === "all" || (braced && template[index] !== "}")) throw new Error("Only literal $Tag template substitutions are supported");
    if (braced) index++;
    yield parameter === undefined ? { tag: tag! } : { literal: parameter }; start = index; index--;
  }
  if (start < template.length) yield { literal: template.slice(start) };
}
