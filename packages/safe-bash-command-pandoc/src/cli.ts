import { PandocError } from "./errors.js";
import type { ConversionOptions, InputSource, MetadataObject, WriteOptions, StreamingOutputCapability } from "./types.js";
import {createFormatRegistry} from "./formats.js";
import { resourceDirectory } from "./resources.js";

/** Native CLI diagnostics; SDK validation continues to use PandocError. */
export class PandocCliError extends PandocError {
  constructor(message: string) {super("E_OPTION", "convert", message);}
}

export interface CommandInputs {
  readonly cwd?: string;
  readonly stdin?: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
  /** Preferred file path: opened lazily and consumed with backpressure. */
  readStream?(path: string, signal: AbortSignal, maxBytes?: number): AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
  readFile?(path: string, signal: AbortSignal, maxBytes?: number): Promise<Uint8Array>;
  /** Lazily acquire a destination sink after conversion preflight. The host owns
   * path resolution and atomic publication guards (for example createFileOutput). */
  createOutput?(path: string, signal: AbortSignal): StreamingOutputCapability;
  writeFile?(path: string, bytes: Uint8Array, signal: AbortSignal): Promise<void>;
}

/** Parsing creates lazy inputs. Only the validated converter may acquire them. */
export function parseConversionArgs(args: readonly string[], files: CommandInputs, signal: AbortSignal, defaultInputs: readonly string[] = []): {options: ConversionOptions; operands: readonly InputSource[] | undefined; destination?: string; warnings: readonly string[]} {
  const options: {-readonly [K in keyof ConversionOptions]?: ConversionOptions[K]} = {};
  const warnings: string[] = [];
  const pdfFonts: InputSource[] = [];
  const metadataJson: MetadataObject[] = [];
  const metadataFiles: InputSource[] = [];
  const operands: InputSource[] = [];
  const variables: Record<string, import("./types.js").MetadataValue> = {};
  let destination: string | undefined;
  let outputSeen = false;
  let yes = false;
  const names = new Map<string, "from" | "to" | "rawContent">([["-f", "from"], ["--from", "from"], ["-r", "from"], ["--read", "from"], ["-t", "to"], ["--to", "to"], ["-w", "to"], ["--write", "to"], ["--raw-content", "rawContent"]]);
  const fail = (message: string): never => {throw new PandocError("E_OPTION", "convert", message);};
  const source = (path: string, metadata = false): InputSource => {
    if (!files.readStream && !files.readFile) fail("File operands require an explicit readStream or readFile capability");
    const split = path.lastIndexOf("/");
    const base = resourceDirectory(split < 0 ? "." : path.slice(0, split) || "/", files.cwd ?? "/");
    return {source: path, base: metadata ? path : base, chunks: (async function* () {
      if (files.readStream) yield* files.readStream(path, signal);
      else yield await files.readFile!(path, signal);
    })()};
  };
  let invalidOption: string | undefined;
  let positional = false;
  let stdinUsed = false;
  for (let i = 0; i < args.length; i++) {
    let arg = args[i]!;
    if (!positional && arg === "--yes") {if (yes) fail("Repeated option: --yes"); yes = true; continue;}
    if (!positional && (arg === "--file-scope" || arg === "--sandbox")) {options[arg === "--file-scope" ? "fileScope" : "sandbox"] = true; continue;}
    if (arg === "--" && !positional) {positional = true; continue;}
    if (arg === "-") {
      if (stdinUsed || !files.stdin) fail("Stdin may be supplied once");
      stdinUsed = true;
      operands.push({chunks: files.stdin!, source: "stdin"}); continue;
    }
    if (positional || !arg.startsWith("-")) {operands.push(source(arg)); continue;}
    // Short options with an argument also accept it in the same token.
    if (arg.length > 2 && ["-f", "-r", "-t", "-w", "-o", "-c", "-F", "-L", "-H", "-B", "-A"].includes(arg.slice(0, 2)) && arg[2] !== "=")
      arg = `${arg.slice(0, 2)}=${arg.slice(2)}`;
    if (arg === "--lossy" || arg === "--standalone" || arg === "-s" || arg === "--fail-if-warnings") {
      const key = arg === "--lossy" ? "lossy" : arg === "--fail-if-warnings" ? "failIfWarnings" : "standalone";
      if (options[key] !== undefined) fail(`Repeated option: ${arg}`);
      options[key] = true; continue;
    }
    if (arg === "--no-highlight") {
      options.highlightStyle = "none";
      warnings.push("Deprecated: --no-highlight. Use --syntax-highlighting=none instead.");
      continue;
    }
    const equals = arg.indexOf("=");
    const name = equals < 0 ? arg : arg.slice(0, equals);
    if (["--toc-depth", "--css", "-c", "--highlight-style", "--syntax-highlighting", "--reference-doc"].includes(name)) {
      const value = equals < 0 ? args[++i] : arg.slice(equals + 1);
      if (!value || value.startsWith("-")) fail(`Missing value: ${name}`);
      if (name === "--toc-depth") options.tocDepth = Number(value);
      else if (name === "--css" || name === "-c") options.css = [...options.css ?? [], value!];
      else if (name === "--highlight-style" || name === "--syntax-highlighting") options.highlightStyle = value!;
      else options.referenceDoc = source(value!);
      continue;
    }
    if (name === "--columns" || name === "--wrap") {
      const value = equals < 0 ? args[++i] : arg.slice(equals + 1);
      if (value === undefined) throw new PandocCliError(`option \`${name}' requires an argument ${name === "--columns" ? "NUMBER" : "auto|none|preserve"}\nTry pandoc --help for more information.`);
      if (name === "--wrap") {
        if (!["auto", "none", "preserve"].includes(value)) invalidOption ??= "--wrap must be auto, none, or preserve";
        else options.wrap = value as NonNullable<WriteOptions["wrap"]>;
      } else {
        const text = value.trim();
        const base = text.slice(0, 2).toLowerCase();
        const digits = base === "0x" ? "0123456789abcdef" : base === "0o" ? "01234567" : "0123456789";
        const body = base === "0x" || base === "0o" ? text.slice(2) : text;
        const width = Number(text);
        if (!body || [...body.toLowerCase()].some(ch => !digits.includes(ch)) || !Number.isSafeInteger(width) || width <= 0)
          invalidOption ??= "Argument of --columns must be a number greater than 0";
        else options.columns = width;
      }
      continue;
    }
    const filterKind = new Map<string, "json" | "lua" | "citeproc">([["--filter", "json"], ["-F", "json"], ["--lua-filter", "lua"], ["-L", "lua"], ["--citeproc", "citeproc"], ["-C", "citeproc"]]).get(name);
    if (filterKind) {
      if (filterKind === "citeproc") {
        if (equals >= 0) fail(`Unexpected value: ${name}`);
        options.filters = [...options.filters ?? [], {kind: filterKind}];
      } else {
        const path = equals < 0 ? args[++i] : arg.slice(equals + 1);
        if (!path || path.startsWith("-")) fail(`Missing value: ${name}`);
        options.filters = [...options.filters ?? [], {kind: filterKind, path: path!}];
      }
      continue;
    }
    const writerOption = new Map<string, string>([["--shift-heading-level-by", "shiftHeadingLevelBy"], ["--eol", "eol"], ["--number-sections", "numberSections"], ["-N", "numberSections"], ["--toc", "toc"], ["--table-of-contents", "toc"], ["--strip-comments", "stripComments"], ["--ascii", "ascii"], ["--standalone", "standalone"]]).get(name);
    if (writerOption) {
      const boolean = ["numberSections", "toc", "stripComments", "ascii", "standalone"].includes(writerOption);
      const value = equals < 0 ? boolean ? "true" : args[++i] : arg.slice(equals + 1);
      if (value === undefined || value === "") fail(`Missing value: ${name}`);
      if (boolean && value !== "true" && value !== "false") fail(`Invalid boolean: ${name}`);
      if (Object.hasOwn(options, writerOption)) fail(`Repeated option: ${name}`);
      Object.assign(options, {[writerOption]: boolean ? value === "true" : ["columns", "shiftHeadingLevelBy"].includes(writerOption) ? Number(value) : value});
      continue;
    }
    const local = new Map<string, "template" | "includeInHeader" | "includeBeforeBody" | "includeAfterBody">([["--template", "template"], ["--include-in-header", "includeInHeader"], ["-H", "includeInHeader"], ["--include-before-body", "includeBeforeBody"], ["-B", "includeBeforeBody"], ["--include-after-body", "includeAfterBody"], ["-A", "includeAfterBody"]]).get(name);
    if (local) {
      const path = equals < 0 ? args[++i] : arg.slice(equals + 1);
      if (!path || path.startsWith("-")) fail(`Missing value: ${name}`);
      if (local === "template") {if (options.template) fail("Repeated template option"); options.template = source(path!);}
      else options[local] = [...(options[local] ?? []), source(path!)];
      continue;
    }
    if (name === "--variable" || name === "--variable-json" || arg.startsWith("-V")) {
      const value = arg === "-V" || (equals < 0 && !arg.startsWith("-V")) ? args[++i] : arg.startsWith("-V") ? arg.slice(2) : arg.slice(equals + 1);
      if (!value) fail("Missing variable value");
      const split = Math.min(...[value!.indexOf("="), value!.indexOf(":")].filter(n => n >= 0));
      const key = Number.isFinite(split) ? value!.slice(0, split) : value!;
      if (!key || ["__proto__", "constructor", "prototype"].includes(key) || [...key].some(ch => !(ch >= "a" && ch <= "z") && !(ch >= "A" && ch <= "Z") && !(ch >= "0" && ch <= "9") && !"_-".includes(ch))) fail("Invalid variable key");
      let content: import("./types.js").MetadataValue = Number.isFinite(split) ? value!.slice(split + 1) : true;
      if (name === "--variable-json") {try {content = JSON.parse(String(content));} catch {fail("Invalid JSON variable value");}}
      if (name !== "--variable-json" && Object.hasOwn(variables, key)) {const previous = variables[key]!; variables[key] = [...(Array.isArray(previous) ? previous : [previous]), content];}
      else variables[key] = content;
      options.variables = variables;
      continue;
    }
    if (name === "--pdf-engine") {
      const engineValue = (equals < 0 ? args[++i] : arg.slice(equals + 1))?.trim().toLowerCase();
      if (!engineValue) fail("Missing value: --pdf-engine");
      if (engineValue === "wkhtmltopdf" || engineValue === "builtin" || engineValue === "internal" || engineValue === "typescript" || engineValue === "pdf") {
        options.to ??= "pdf";
        continue;
      }
      fail("External PDF engines are forbidden; use the built-in TypeScript PDF writer");
    }
    const publication = new Map<string, readonly ["pdf" | "epub", string]>([
      ["--pdf-page-size", ["pdf", "pageSize"]], ["--pdf-orientation", ["pdf", "orientation"]],
      ["--pdf-margin", ["pdf", "margin"]], ["--pdf-font-size", ["pdf", "fontSize"]], ["--pdf-line-height", ["pdf", "lineHeight"]],
      ["--epub-title", ["epub", "title"]], ["--epub-language", ["epub", "language"]],
      ["--epub-identifier", ["epub", "identifier"]], ["--epub-chapter-level", ["epub", "chapterLevel"]]
    ] as const).get(name);
    if (publication) {
      const value = equals < 0 ? args[++i] : arg.slice(equals + 1);
      if (!value) fail(`Missing value: ${name}`);
      const [kind, key] = publication;
      const numeric = ["margin", "fontSize", "lineHeight", "chapterLevel"].includes(key);
      const entry = numeric ? Number(value) : value;
      options[kind] = {...options[kind], [key]: entry};
      continue;
    }
    if (name === "--pdf-font" || name === "--pdf-page") {
      const value = equals < 0 ? args[++i] : arg.slice(equals + 1);
      if (!value || value.startsWith("-")) fail(`Missing value: ${name}`);
      if (name === "--pdf-font") {
        if (["serif", "sans", "mono"].includes(value!)) options.pdf = {...options.pdf, font: value as "serif" | "sans" | "mono"};
        else pdfFonts.push(source(value!));
      }
      else {
        if (options.pdfPage !== undefined) fail("Repeated pdf-page option");
        const parts = value!.split(",");
        if (parts.length !== 3 || parts.some(part => !part.trim() || !Number.isFinite(Number(part)))) fail("pdf-page requires WIDTH,HEIGHT,MARGIN in points");
        options.pdfPage = {width: Number(parts[0]), height: Number(parts[1]), margin: Number(parts[2])};
      }
      continue;
    }
    if (name === "--resource-path" || name === "--extract-media") {
      const value = equals < 0 ? args[++i] : arg.slice(equals + 1);
      if (!value || value.startsWith("-")) fail(`Missing value: ${name}`);
      if (name === "--resource-path") {
        const paths = value!.split(":");
        if (paths.some(path => !path)) fail("Empty resource-path directory");
        options.resourcePath = paths;
      } else {
        if (options.extractMedia !== undefined) fail("Repeated extract-media option");
        options.extractMedia = value!;
      }
      continue;
    }
    if (name === "--embed-resources" || name === "--self-contained") {
      const value = equals < 0 ? "true" : arg.slice(equals + 1);
      if (value !== "true" && value !== "false") fail(`Invalid boolean: ${name}`);
      if (value === "true") {
        options.standalone ??= true;
        (options as { embedResources?: boolean }).embedResources = true;
      }
      continue;
    }
    if (name === "--slide-level") {
      const value = equals < 0 ? args[++i] : arg.slice(equals + 1);
      if (!value || value.startsWith("-")) fail(`Missing value: ${name}`);
      metadataJson.push({ "pptx-slide-level": value! });
      continue;
    }
    if (name === "--bibliography" || name === "--csl") {
      const path = equals < 0 ? args[++i] : arg.slice(equals + 1);
      if (!path || path.startsWith("-")) fail(`Missing value: ${name}`);
      if (name === "--bibliography") {
        const index = metadataJson.findIndex(layer => Object.hasOwn(layer, "bibliography"));
        if (index < 0) metadataJson.push({bibliography: path!});
        else {
          const previous = metadataJson[index]!.bibliography!;
          metadataJson[index] = {bibliography: [...Array.isArray(previous) ? previous : [previous], path!]};
        }
      } else {
        metadataJson.push({ csl: path! });
      }
      continue;
    }
    if (name === "--metadata-file") {
      const path = equals < 0 ? args[++i] : arg.slice(equals + 1);
      if (!path || path.startsWith("-")) fail("Missing value: --metadata-file");
      metadataFiles.push(source(path!, true)); continue;
    }
    if (name === "-o" || name === "--output") {
      const path = equals < 0 ? args[++i] : arg.slice(equals + 1);
      if (!path || outputSeen || (path !== "-" && !files.writeFile && !files.createOutput)) fail("Output requires one path and an explicit createOutput or writeFile capability");
      outputSeen = true;
      destination = path === "-" ? undefined : path; continue;
    }
    if (arg === "--metadata" || arg.startsWith("--metadata=") || arg.startsWith("-M")) {
      const value = arg === "--metadata" || arg === "-M" ? args[++i] : arg.startsWith("--metadata=") ? arg.slice(11) : arg.slice(2);
      if (value === undefined) fail("Missing metadata value");
      const split = Math.min(...[value!.indexOf("="), value!.indexOf(":")].filter(n => n >= 0));
      if (split < 1 || value === "") fail("Metadata requires a key");
      const key = Number.isFinite(split) ? value!.slice(0, split) : value!;
      if (["__proto__", "constructor", "prototype"].includes(key) || [...key].some(ch => !(ch >= "a" && ch <= "z") && !(ch >= "A" && ch <= "Z") && !(ch >= "0" && ch <= "9") && ch !== "-" && ch !== "_")) fail("Invalid metadata key");
      const content = Number.isFinite(split) ? value!.slice(split + 1) : "true";
      if (content.startsWith("{") || content.startsWith("[") || content.startsWith('"') || ["true", "false", "null"].includes(content)) {
        let parsed: unknown;
        try {parsed = JSON.parse(content);} catch {fail("Invalid JSON metadata value");}
        metadataJson.push({[key]: parsed as import("./types.js").MetadataValue});
      } else {
        // Put all CLI assignments in one ordered JSON stream so types can collide.
        metadataJson.push({[key]: content});
      }
      continue;
    }
    const key = names.get(name);
    if (!key) fail(`Unsupported option: ${name}`);
    if (options[key!] !== undefined) fail(`Repeated option: ${name}`);
    const value = equals < 0 ? args[++i] : arg.slice(equals + 1);
    if (!value || value.startsWith("-")) fail(`Missing value: ${name}`);
    if (key === "rawContent") {if (value !== "reject" && value !== "escape" && value !== "retain") fail("Invalid raw-content policy"); options.rawContent = value as "reject" | "escape" | "retain";}
    else if (key === "from" || key === "to") options[key] = value!;
  }
  if (invalidOption) throw new PandocCliError(invalidOption);
  if (!operands.length) for (const path of defaultInputs) {
    if (path === "-") {
      if (stdinUsed || !files.stdin) fail("Stdin may be supplied once");
      stdinUsed = true;
      operands.push({source: "stdin", chunks: files.stdin!});
    } else operands.push(source(path));
  }
  const registry = createFormatRegistry();
  if (!options.from) {
    const hints = new Set(operands.filter(input => input.source !== "stdin" && input.source !== undefined).map(input => {
      const path = input.source!;
      return path.lastIndexOf(".") > path.lastIndexOf("/") ? registry.infer(path, "read") : undefined;
    }).filter((hint): hint is string => hint !== undefined));
    if (hints.size > 1) fail("Conflicting input suffixes; select -f explicitly");
    options.from = hints.values().next().value ?? "markdown";
  }
  if (!options.to) options.to = destination !== undefined && destination.lastIndexOf(".") > destination.lastIndexOf("/") ? registry.infer(destination, "write") : "html5";
  if (destination !== undefined && options.extractMedia !== undefined) {
    const output = resourceDirectory(destination, files.cwd ?? "/");
    const media = resourceDirectory(options.extractMedia, files.cwd ?? "/");
    if (output === media || media === "/" || output.startsWith(`${media}/`)) fail("Output cannot be inside the extraction directory");
  }
  if (metadataJson.some(m => "bibliography" in m) && !(options.filters ?? []).some(f => f.kind === "citeproc")) {
    options.filters = [...(options.filters ?? []), { kind: "citeproc" }];
  }
  return {warnings, options: {lossy: true, ...options, from: options.from!, to: options.to!, ...(yes ? {yes: true} : {}), ...(pdfFonts.length ? {pdfFonts} : {}), ...(metadataJson.length ? {metadataJson} : {}), ...(metadataFiles.length ? {metadataFiles} : {})}, operands: operands.length ? operands : undefined, ...(destination === undefined ? {} : {destination})};
}
